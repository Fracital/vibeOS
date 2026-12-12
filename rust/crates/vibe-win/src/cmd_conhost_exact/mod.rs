//! Zero-dependency `#![forbid(unsafe_code)]` Rust implementation of Windows
//! `cmd.exe`, `.bat`/`.cmd` batch interpreter, `command.com`, `rundll32.exe`,
//! and `msiexec.exe`.

#![forbid(unsafe_code)]

pub mod batch_parser;
pub mod cmd_runtime;

pub use batch_parser::{
    ArithEnv, CommandNode, CompareOp, ExpansionContext, ForKind, IfCondition, PathMeta, RedirKind,
    RedirTarget, Redirection, SimpleCommand, apply_path_modifiers, eval_set_a, expand_delayed,
    expand_for_vars, expand_percent, normalize_windows_path, parse_command_line,
    resolve_full_windows_path, split_batch_statements, tokenize_args, unquote,
};
pub use cmd_runtime::{
    CmdResult, CmdRuntime, EnvStore, FsEntry, MsiAction, MsiUiLevel, MsiexecInvocation,
    MsiexecParser, RegValue, Rundll32Invocation, Rundll32Parser, VirtualDir, VirtualFile,
    VirtualFs, VirtualHost, VirtualProcess, VirtualRegistry, VirtualService, VirtualSocket,
    wildcard_match,
};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_delayed_expansion_for_l_and_set_a() {
        let mut rt = CmdRuntime::new();
        let script = r#"
@ECHO OFF
SETLOCAL ENABLEDELAYEDEXPANSION
SET SUM=0
FOR /L %%i IN (1,1,5) DO (
    SET /A SUM+=%%i
    ECHO step=%%i sum=!SUM!
)
SET /A "EXPR=(0x10 + 010) * 2 - (1 << 3)"
ECHO expr=!EXPR!
ENDLOCAL
ECHO after=%SUM%
"#;
        let res = rt.run_batch(script, "C:\\Users\\dev\\sum.bat", &[]);
        assert_eq!(res.exit_code, 0, "stderr: {}", res.stderr);
        let lines: Vec<&str> = res.stdout.lines().collect();
        assert_eq!(
            lines,
            vec![
                "step=1 sum=1",
                "step=2 sum=3",
                "step=3 sum=6",
                "step=4 sum=10",
                "step=5 sum=15",
                // (16 + 8) * 2 - 8 = 40
                "expr=40",
                "after=",
            ]
        );
    }

    #[test]
    fn test_set_a_c_precedence_and_bitwise() {
        let mut vars = std::collections::BTreeMap::<String, String>::new();
        let val = eval_set_a(
            "a=3, b=4, c = a + b * 2, d = (c << 1) | 0x05, e = ~0 & 0xFF, f = !0 + !5",
            &mut vars,
        )
        .expect("SET /A should succeed");
        assert_eq!(vars.get("a").map(String::as_str), Some("3"));
        assert_eq!(vars.get("b").map(String::as_str), Some("4"));
        assert_eq!(vars.get("c").map(String::as_str), Some("11"));
        assert_eq!(vars.get("d").map(String::as_str), Some("23"));
        assert_eq!(vars.get("e").map(String::as_str), Some("255"));
        assert_eq!(vars.get("f").map(String::as_str), Some("1"));
        assert_eq!(val, 1);
    }

    #[test]
    fn test_for_f_file_string_and_command() {
        let mut rt = CmdRuntime::new();
        rt.host
            .fs
            .write_file(
                "C:\\Users\\dev\\data.txt",
                b"# header comment\nalpha,10,first item\nbeta,20,second item\n",
            )
            .unwrap();

        let script = r#"
@ECHO OFF
FOR /F "eol=# tokens=1,2* delims=," %%a IN (data.txt) DO (
    ECHO K=%%a V=%%b R=%%c
)
FOR /F "tokens=2 delims=:" %%x IN ("foo:bar:baz") DO ECHO STR=%%x
FOR /F "usebackq tokens=1" %%p IN (`ECHO hello world`) DO ECHO CMD=%%p
"#;
        let res = rt.run_batch(script, "C:\\Users\\dev\\parse.bat", &[]);
        assert_eq!(res.exit_code, 0, "stderr: {}", res.stderr);
        let lines: Vec<&str> = res.stdout.lines().collect();
        assert_eq!(
            lines,
            vec![
                "K=alpha V=10 R=first item",
                "K=beta V=20 R=second item",
                "STR=bar",
                "CMD=hello",
            ]
        );
    }

    #[test]
    fn test_if_conditions_and_else_blocks() {
        let mut rt = CmdRuntime::new();
        rt.host
            .fs
            .write_file("C:\\Users\\dev\\flag.txt", b"ok")
            .unwrap();

        let script = r#"
@ECHO OFF
SET MODE=Debug
IF /I "%MODE%"=="debug" (
    ECHO mode-ok
) ELSE (
    ECHO mode-bad
)
IF EXIST flag.txt ECHO file-exists
IF NOT EXIST missing.txt ECHO missing-confirmed
IF DEFINED MODE ECHO mode-defined
SET NUM=15
IF %NUM% GTR 10 (
    IF %NUM% LEQ 20 ECHO in-range
)
IF %NUM% NEQ 99 ECHO not-99
"#;
        let res = rt.run_batch(script, "C:\\Users\\dev\\cond.bat", &[]);
        assert_eq!(res.exit_code, 0, "stderr: {}", res.stderr);
        let lines: Vec<&str> = res.stdout.lines().collect();
        assert_eq!(
            lines,
            vec![
                "mode-ok",
                "file-exists",
                "missing-confirmed",
                "mode-defined",
                "in-range",
                "not-99",
            ]
        );
    }

    #[test]
    fn test_call_subroutine_args_modifiers_shift_and_exit_b() {
        let mut rt = CmdRuntime::new();
        let script = r#"
@ECHO OFF
ECHO script=%~dpnx0
CALL :worker "C:\Tools\app.exe" first second
ECHO rc=%ERRORLEVEL%
GOTO :EOF

:worker
ECHO name=%~nx1
SHIFT
ECHO a1=%1 a2=%2
EXIT /B 42
"#;
        let res = rt.run_batch(script, "C:\\Users\\dev\\main.bat", &[]);
        assert_eq!(res.exit_code, 42, "stderr: {}", res.stderr);
        let lines: Vec<&str> = res.stdout.lines().collect();
        assert_eq!(
            lines,
            vec![
                "script=C:\\Users\\dev\\main.bat",
                "name=app.exe",
                "a1=first a2=second",
                "rc=42",
            ]
        );
    }

    #[test]
    fn test_pipes_chaining_and_redirections_2_to_1_and_nul() {
        let mut rt = CmdRuntime::new();
        let script = r#"
@ECHO OFF
ECHO line one> out.txt
ECHO line two>> out.txt
ECHO error target>> out.txt
TYPE out.txt | FINDSTR /I "two error" > filtered.txt
TYPE filtered.txt
TYPE nonexistent.txt 2>NUL || ECHO recovered
TYPE nonexistent.txt 2>&1 > combined.txt
TYPE combined.txt
"#;
        let res = rt.run_batch(script, "C:\\Users\\dev\\io.bat", &[]);
        assert_eq!(res.exit_code, 0, "stderr: {}", res.stderr);
        assert!(res.stderr.is_empty(), "expected empty stderr, got: {}", res.stderr);
        assert!(res.stdout.contains("line two\n"));
        assert!(res.stdout.contains("error target\n"));
        assert!(res.stdout.contains("recovered\n"));
        assert!(
            res.stdout
                .contains("The system cannot find the file specified.")
        );
    }

    #[test]
    fn test_filesystem_commands_dir_copy_xcopy_move_ren_del_findstr_where() {
        let mut rt = CmdRuntime::new();
        let script = r#"
@ECHO OFF
MD work\sub
ECHO hello alpha> work\a.txt
ECHO hello beta> work\sub\b.txt
COPY work\a.txt work\a_copy.txt >NUL
REN work\a_copy.txt a_ren.txt
XCOPY /S work backup >NUL
DIR /B /S backup
FINDSTR /I /N "beta" backup\sub\b.txt
WHERE cmd
PUSHD work
CD
POPD
CD
DEL work\a_ren.txt
RD /S /Q work
IF NOT EXIST work ECHO cleaned
"#;
        let res = rt.run_batch(script, "C:\\Users\\dev\\fs.bat", &[]);
        assert_eq!(res.exit_code, 0, "stderr: {}", res.stderr);
        assert!(res.stdout.contains("C:\\Users\\dev\\backup\\a.txt"));
        assert!(res.stdout.contains("C:\\Users\\dev\\backup\\sub\\b.txt"));
        assert!(res.stdout.contains("1:hello beta"));
        assert!(res.stdout.contains("C:\\Windows\\System32\\cmd.exe"));
        assert!(res.stdout.contains("C:\\Users\\dev\\work\n"));
        assert!(res.stdout.contains("C:\\Users\\dev\n"));
        assert!(res.stdout.contains("cleaned\n"));
    }

    #[test]
    fn test_reg_sc_tasklist_taskkill_and_system_commands() {
        let mut rt = CmdRuntime::new();
        let script = r#"
@ECHO OFF
REG ADD HKCU\Software\VibeTest /v Version /t REG_SZ /d 1.0 /f >NUL
REG QUERY HKCU\Software\VibeTest /v Version
REG DELETE HKCU\Software\VibeTest /v Version /f >NUL
SC START wuauserv >NUL
SC QUERY wuauserv
START "Worker" notepad.exe test.txt
TASKLIST /FO CSV /NH
TASKKILL /IM notepad.exe /F
WHOAMI
HOSTNAME
IPCONFIG
NETSTAT -ano
"#;
        let res = rt.run_batch(script, "C:\\Users\\dev\\sys.bat", &[]);
        assert_eq!(res.exit_code, 0, "stderr: {}", res.stderr);
        assert!(res.stdout.contains("Version    REG_SZ    1.0"));
        assert!(res.stdout.contains("STATE              : 4  RUNNING"));
        assert!(res.stdout.contains("\"notepad.exe\""));
        assert!(res.stdout.contains("SUCCESS: The process \"notepad.exe\""));
        assert!(res.stdout.contains("vibeos\\dev"));
        assert!(res.stdout.contains("VIBEOS"));
        assert!(res.stdout.contains("10.0.2.15"));
        assert!(res.stdout.contains("0.0.0.0:135"));
    }

    #[test]
    fn test_rundll32_and_msiexec_parsers_and_runtime_dispatch() {
        let r1 = Rundll32Parser::parse(
            r#"rundll32.exe "C:\Program Files\Demo\my.dll",EntryFunc arg1 "arg two""#,
        )
        .unwrap();
        assert_eq!(r1.dll_path, "C:\\Program Files\\Demo\\my.dll");
        assert_eq!(r1.entry_point, "EntryFunc");
        assert_eq!(r1.ordinal, None);
        assert_eq!(r1.args_list, vec!["arg1", "arg two"]);

        let r2 = Rundll32Parser::parse("rundll32 user32.dll,#123 lock").unwrap();
        assert_eq!(r2.dll_path, "user32.dll");
        assert_eq!(r2.entry_point, "#123");
        assert_eq!(r2.ordinal, Some(123));

        let m1 = MsiexecParser::parse(
            r#"msiexec /i "C:\Temp\setup.msi" /qn /norestart /l*v C:\Temp\install.log INSTALLDIR="C:\App" ALLUSERS=1"#,
        )
        .unwrap();
        assert_eq!(m1.action, MsiAction::Install);
        assert_eq!(m1.target, "C:\\Temp\\setup.msi");
        assert_eq!(m1.ui_level, MsiUiLevel::None);
        assert!(m1.norestart);
        assert_eq!(m1.log_flags.as_deref(), Some("*v"));
        assert_eq!(m1.log_path.as_deref(), Some("C:\\Temp\\install.log"));
        assert_eq!(m1.properties.get("INSTALLDIR").map(String::as_str), Some("C:\\App"));
        assert_eq!(m1.properties.get("ALLUSERS").map(String::as_str), Some("1"));

        let mut rt = CmdRuntime::new();
        let res = rt.run_batch(
            "rundll32.exe shell32.dll,Control_RunDLL desk.cpl\nmsiexec.exe /x {1234-5678} /q\n",
            "C:\\Users\\dev\\deploy.bat",
            &[],
        );
        assert_eq!(res.exit_code, 0);
        assert_eq!(rt.host.rundll32_calls.len(), 1);
        assert_eq!(rt.host.rundll32_calls[0].entry_point, "Control_RunDLL");
        assert_eq!(rt.host.msiexec_calls.len(), 1);
        assert_eq!(rt.host.msiexec_calls[0].action, MsiAction::Uninstall);
        assert_eq!(rt.host.msiexec_calls[0].ui_level, MsiUiLevel::None);
    }

    #[test]
    fn test_var_substitution_substring_comments_and_shells() {
        let mut rt = CmdRuntime::new();
        let script = r#"
@ECHO OFF
REM This comment has & | > ignored
:: Label style comment
SET STR=Hello_World_2026
ECHO sub=%STR:World=vibeOS%
ECHO slice1=%STR:~6,5%
ECHO slice2=%STR:~-4%
ECHO slice3=%STR:~0,-5%
ECHO star=%STR:*_=after_%
"#;
        let res = rt.run_batch(script, "C:\\Users\\dev\\str.bat", &[]);
        assert_eq!(res.exit_code, 0, "stderr: {}", res.stderr);
        let lines: Vec<&str> = res.stdout.lines().collect();
        assert_eq!(
            lines,
            vec![
                "sub=Hello_vibeOS_2026",
                "slice1=World",
                "slice2=2026",
                "slice3=Hello_World",
                "star=after_World_2026",
            ]
        );

        let c1 = rt.run_cmd_exe(&["cmd.exe", "/C", "ECHO", "from-cmd"]);
        assert_eq!(c1.exit_code, 0);
        assert_eq!(c1.stdout.trim(), "from-cmd");

        let c2 = rt.run_command_com(&["command.com", "/C", "VER"]);
        assert_eq!(c2.exit_code, 0);
        assert!(c2.stdout.contains("MS-DOS"));
    }

    #[test]
    fn test_console_builtins_color_cls_title_mode_chcp_prompt_pause_choice_timeout() {
        let mut rt = CmdRuntime::new();
        assert_eq!(rt.color, "07");
        assert_eq!(rt.bg_hex(), "#000000");
        assert_eq!(rt.fg_hex(), "#C0C0C0");

        let r = rt.run_command("COLOR 0A");
        assert_eq!(r.exit_code, 0);
        assert_eq!(rt.color, "0A");
        assert_eq!(rt.bg_hex(), "#000000");
        assert_eq!(rt.fg_hex(), "#00FF00");

        let r = rt.run_command("COLOR 1F");
        assert_eq!(r.exit_code, 0);
        assert_eq!(rt.color, "1F");
        assert_eq!(rt.bg_hex(), "#000080");
        assert_eq!(rt.fg_hex(), "#FFFFFF");

        // Same bg==fg sets ERRORLEVEL=1 and does not change colors
        let r = rt.run_command("COLOR 00");
        assert_eq!(r.exit_code, 1);
        assert_eq!(rt.errorlevel, 1);
        assert_eq!(rt.color, "1F");

        // Bare COLOR resets to 07
        let r = rt.run_command("COLOR");
        assert_eq!(r.exit_code, 0);
        assert_eq!(rt.color, "07");

        // CLS
        rt.cursor_x = 12;
        rt.cursor_y = 8;
        let r = rt.run_command("CLS");
        assert_eq!(r.exit_code, 0);
        assert!(rt.screen_cleared);
        assert_eq!((rt.cursor_x, rt.cursor_y), (0, 0));

        // TITLE
        let r = rt.run_command("TITLE My Console");
        assert_eq!(r.exit_code, 0);
        assert_eq!(rt.title, "My Console");

        // MODE & CHCP
        let r = rt.run_command("MODE CON COLS=120 LINES=40");
        assert_eq!(r.exit_code, 0);
        assert_eq!((rt.console_cols, rt.console_lines), (120, 40));

        let r = rt.run_command("CHCP 65001");
        assert_eq!(r.exit_code, 0);
        assert_eq!(rt.code_page, 65001);
        assert!(r.stdout.contains("65001"));

        let r = rt.run_command("CHCP 999999");
        assert_eq!(r.exit_code, 1);
        assert_eq!(rt.code_page, 65001);

        // PROMPT, PAUSE, CHOICE, TIMEOUT
        let _ = rt.run_command("PROMPT [$N]$S$P$G");
        assert_eq!(rt.format_prompt(), "[C] C:\\Users\\dev>");
        let _ = rt.run_command("PROMPT");
        assert_eq!(rt.format_prompt(), "C:\\Users\\dev>");

        let r = rt.run_command("PAUSE");
        assert_eq!(r.exit_code, 0);
        assert!(r.stdout.contains("Press any key to continue"));

        let r = rt.run_command("CHOICE /C ABC /D C /T 1 /M Select");
        assert_eq!(r.exit_code, 3);
        assert!(r.stdout.contains("Select [A,B,C]?C"));

        let r = rt.run_command("TIMEOUT /T 5 /NOBREAK");
        assert_eq!(r.exit_code, 0);
        assert!(r.stdout.contains("Waiting for 5 seconds, press CTRL+C to quit"));
    }
}
