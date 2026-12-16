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
        let res = rt.run_batch(script, "C:\\Users\\Darcy Reed\\sum.bat", &[]);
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
                "C:\\Users\\Darcy Reed\\data.txt",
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
        let res = rt.run_batch(script, "C:\\Users\\Darcy Reed\\parse.bat", &[]);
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
            .write_file("C:\\Users\\Darcy Reed\\flag.txt", b"ok")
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
        let res = rt.run_batch(script, "C:\\Users\\Darcy Reed\\cond.bat", &[]);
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
        let res = rt.run_batch(script, "C:\\Users\\Darcy Reed\\main.bat", &[]);
        assert_eq!(res.exit_code, 42, "stderr: {}", res.stderr);
        let lines: Vec<&str> = res.stdout.lines().collect();
        assert_eq!(
            lines,
            vec![
                "script=C:\\Users\\Darcy Reed\\main.bat",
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
        let res = rt.run_batch(script, "C:\\Users\\Darcy Reed\\io.bat", &[]);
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
        let res = rt.run_batch(script, "C:\\Users\\Darcy Reed\\fs.bat", &[]);
        assert_eq!(res.exit_code, 0, "stderr: {}", res.stderr);
        assert!(res.stdout.contains("C:\\Users\\Darcy Reed\\backup\\a.txt"));
        assert!(res.stdout.contains("C:\\Users\\Darcy Reed\\backup\\sub\\b.txt"));
        assert!(res.stdout.contains("1:hello beta"));
        assert!(res.stdout.contains("C:\\Windows\\System32\\cmd.exe"));
        assert!(res.stdout.contains("C:\\Users\\Darcy Reed\\work\n"));
        assert!(res.stdout.contains("C:\\Users\\Darcy Reed\n"));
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
        let res = rt.run_batch(script, "C:\\Users\\Darcy Reed\\sys.bat", &[]);
        assert_eq!(res.exit_code, 0, "stderr: {}", res.stderr);
        assert!(res.stdout.contains("Version    REG_SZ    1.0"));
        assert!(res.stdout.contains("STATE              : 4  RUNNING"));
        assert!(res.stdout.contains("\"notepad.exe\""));
        assert!(res.stdout.contains("SUCCESS: The process \"notepad.exe\""));
        assert!(res.stdout.contains("vibeos\\Darcy Reed"));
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
            "C:\\Users\\Darcy Reed\\deploy.bat",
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
        let res = rt.run_batch(script, "C:\\Users\\Darcy Reed\\str.bat", &[]);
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
        assert_eq!(rt.format_prompt(), "[C] C:\\Users\\Darcy Reed>");
        let _ = rt.run_command("PROMPT");
        assert_eq!(rt.format_prompt(), "C:\\Users\\Darcy Reed>");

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

    #[test]
    fn test_multi_user_cmd_for_user_whoami_net_user_and_quser() {
        let mut rt = CmdRuntime::for_user("Alice", "C:\\Users\\Alice");
        assert_eq!(rt.cwd, "C:\\Users\\Alice");
        assert_eq!(rt.host.env.get("USERNAME"), Some("Alice"));
        assert_eq!(rt.host.env.get("USERPROFILE"), Some("C:\\Users\\Alice"));
        assert_eq!(rt.host.env.get("HOMEPATH"), Some("\\Users\\Alice"));
        assert_eq!(
            rt.host.env.get("TEMP"),
            Some("C:\\Users\\Alice\\AppData\\Local\\Temp")
        );
        assert!(rt.host.fs.is_dir("C:\\Users\\Alice\\Desktop"));
        assert!(rt.host.fs.is_dir("C:\\Users\\Alice\\Documents"));

        let who = rt.run_command("whoami");
        assert_eq!(who.exit_code, 0);
        assert_eq!(who.stdout.trim(), "vibeos\\Alice");

        let who_user = rt.run_command("whoami /user");
        assert_eq!(who_user.exit_code, 0);
        assert!(who_user.stdout.contains("S-1-5-21-3623811015-3361044348-30300820-"));

        let who_groups = rt.run_command("whoami /groups");
        assert_eq!(who_groups.exit_code, 0);
        assert!(who_groups.stdout.contains("GROUP INFORMATION"));
        assert!(who_groups.stdout.contains("BUILTIN\\Users"));
        assert!(who_groups.stdout.contains("S-1-5-32-545"));

        // net user add, list, inspect, delete
        let add = rt.run_command("net user Bob Secret123 /add");
        assert_eq!(add.exit_code, 0, "stderr: {}", add.stderr);
        let list = rt.run_command("net user");
        assert_eq!(list.exit_code, 0);
        assert!(list.stdout.contains("Administrator"));
        assert!(list.stdout.contains("Alice"));
        assert!(list.stdout.contains("Bob"));

        let detail = rt.run_command("net user Bob");
        assert_eq!(detail.exit_code, 0);
        assert!(detail.stdout.contains("User name                    Bob"));
        assert!(detail.stdout.contains("*Users"));

        // Built-in delete rejected
        let del_admin = rt.run_command("net user Administrator /delete");
        assert_eq!(del_admin.exit_code, 2);

        let del_bob = rt.run_command("net user Bob /delete");
        assert_eq!(del_bob.exit_code, 0);

        // quser / query user / query session / qwinsta
        let qu = rt.run_command("quser");
        assert_eq!(qu.exit_code, 0);
        assert!(qu.stdout.contains("alice"));
        assert!(qu.stdout.contains("Active"));

        let qs = rt.run_command("query session");
        assert_eq!(qs.exit_code, 0);
        assert!(qs.stdout.contains("services"));
        assert!(qs.stdout.contains("console"));
        assert!(qs.stdout.contains("alice"));

        let qw = rt.run_command("qwinsta");
        assert_eq!(qw.exit_code, 0);
        assert_eq!(qw.stdout, qs.stdout);
    }

    #[test]
    fn test_auto_scroll_to_bottom_after_100_plus_lines() {
        let mut rt = CmdRuntime::new();
        assert_eq!(rt.viewport_rows, 25);
        assert!(rt.auto_scroll);
        assert_eq!(rt.scroll_offset, 0);

        for i in 1..=120 {
            rt.write_line(&format!("line {:03}", i));
        }
        assert_eq!(rt.output_lines.len(), 120);
        assert_eq!(rt.max_scroll(), 95);
        assert_eq!(rt.scroll_offset, 95);
        let vis = rt.visible_lines();
        assert_eq!(vis.len(), 25);
        assert_eq!(vis.first().map(String::as_str), Some("line 096"));
        assert_eq!(vis.last().map(String::as_str), Some("line 120"));

        // Scrolling up pauses auto_scroll
        rt.scroll_by(-30);
        assert_eq!(rt.scroll_offset, 65);
        assert!(!rt.auto_scroll);

        // Keystroke snaps back to bottom and re-enables auto_scroll
        rt.on_keystroke();
        assert!(rt.auto_scroll);
        assert_eq!(rt.scroll_offset, rt.max_scroll());

        // exec_command appends prompt + output and stays pinned to bottom
        let res = rt.exec_command("ECHO latest-output");
        assert_eq!(res.exit_code, 0);
        assert_eq!(rt.scroll_offset, rt.max_scroll());
        assert_eq!(
            rt.visible_lines().last().map(String::as_str),
            Some("latest-output")
        );

        // CLS clears scrollback and resets scroll_offset to 0
        let cls = rt.run_command("CLS");
        assert_eq!(cls.exit_code, 0);
        assert!(rt.output_lines.is_empty());
        assert_eq!(rt.scroll_offset, 0);
    }

    #[test]
    fn test_nt51_dir_wide_bare_sort_commas_and_label() {
        let mut rt = CmdRuntime::new();
        rt.host
            .fs
            .write_file("C:\\Users\\Darcy Reed\\big.bin", &vec![b'x'; 12_345])
            .unwrap();
        rt.host
            .fs
            .write_file("C:\\Users\\Darcy Reed\\alpha.txt", b"hello")
            .unwrap();
        rt.host.fs.mkdir_all("C:\\Users\\Darcy Reed\\SubDir");

        // Clear label -> authentic "has no label." header
        let lbl = rt.run_command("LABEL /NONE");
        assert_eq!(lbl.exit_code, 0);

        let dir = rt.run_command("DIR");
        assert_eq!(dir.exit_code, 0);
        assert!(dir.stdout.contains("Volume in drive C has no label."));
        assert!(dir.stdout.contains("Volume Serial Number is"));
        assert!(dir.stdout.contains("Directory of C:\\Users\\Darcy Reed"));
        assert!(dir.stdout.contains("<DIR>"));
        assert!(dir.stdout.contains("12,345"));
        assert!(dir.stdout.contains("File(s)"));
        assert!(dir.stdout.contains("bytes free"));

        // Wide format wraps directories in [brackets]
        let wide = rt.run_command("DIR /W");
        assert_eq!(wide.exit_code, 0);
        assert!(wide.stdout.contains("[SubDir]"));
        assert!(wide.stdout.contains("big.bin"));
        assert!(wide.stdout.contains("bytes free"));

        // Bare format with /O:S (size ascending: alpha.txt before big.bin)
        let bare_size = rt.run_command("DIR /B /A:-D /O:S");
        assert_eq!(bare_size.exit_code, 0);
        let lines: Vec<&str> = bare_size.stdout.lines().collect();
        let pos_alpha = lines.iter().position(|&l| l == "alpha.txt").unwrap();
        let pos_big = lines.iter().position(|&l| l == "big.bin").unwrap();
        assert!(pos_alpha < pos_big);
    }

    #[test]
    fn test_tree_attrib_fc_chkdsk_sort_more_clip_doskey_help_and_pipes() {
        let mut rt = CmdRuntime::new();
        rt.host.fs.mkdir_all("C:\\Users\\Darcy Reed\\proj\\src");
        rt.host
            .fs
            .write_file("C:\\Users\\Darcy Reed\\proj\\src\\main.rs", b"fn main() {}\n")
            .unwrap();
        rt.host
            .fs
            .write_file("C:\\Users\\Darcy Reed\\f1.txt", b"zeta\nalpha\nmid\n")
            .unwrap();
        rt.host
            .fs
            .write_file("C:\\Users\\Darcy Reed\\f2.txt", b"zeta\nalpha\nmid\n")
            .unwrap();

        // TREE /F /A
        let tree = rt.run_command("TREE /F /A proj");
        assert_eq!(tree.exit_code, 0);
        assert!(tree.stdout.contains("\\---src"));
        assert!(tree.stdout.contains("main.rs"));

        // Piping: dir C:\ | find /i "win"
        let piped = rt.run_command(r#"dir C:\ | find /i "win""#);
        assert_eq!(piped.exit_code, 0);
        assert!(piped.stdout.contains("Windows"));

        // Piping: TYPE f1.txt | SORT /R
        let sorted = rt.run_command("TYPE f1.txt | SORT /R");
        assert_eq!(sorted.exit_code, 0);
        let s_lines: Vec<&str> = sorted.stdout.lines().collect();
        assert_eq!(s_lines, vec!["zeta", "mid", "alpha"]);

        // Piping into CLIP
        let clipped = rt.run_command("ECHO clipboard-payload | CLIP");
        assert_eq!(clipped.exit_code, 0);
        assert_eq!(rt.clipboard.trim(), "clipboard-payload");

        // MORE
        let more = rt.run_command("TYPE f1.txt | MORE");
        assert_eq!(more.exit_code, 0);
        assert!(more.stdout.contains("alpha"));

        // ATTRIB +R / query
        let set_attr = rt.run_command("ATTRIB +R f1.txt");
        assert_eq!(set_attr.exit_code, 0);
        let get_attr = rt.run_command("ATTRIB f1.txt");
        assert_eq!(get_attr.exit_code, 0);
        assert!(get_attr.stdout.contains('R'));

        // FC identical files
        let fc = rt.run_command("FC f1.txt f2.txt");
        assert_eq!(fc.exit_code, 0);
        assert!(fc.stdout.contains("FC: no differences encountered"));

        // CHKDSK
        let chk = rt.run_command("CHKDSK");
        assert_eq!(chk.exit_code, 0);
        assert!(chk.stdout.contains("Windows has checked the file system and found no problems."));

        // DOSKEY /HISTORY
        let hist = rt.run_command("DOSKEY /HISTORY");
        assert_eq!(hist.exit_code, 0);
        assert!(hist.stdout.contains("CHKDSK"));

        // HELP
        let help = rt.run_command("HELP");
        assert_eq!(help.exit_code, 0);
        assert!(help.stdout.contains("IPCONFIG"));
        assert!(help.stdout.contains("WMIC"));
    }

    #[test]
    fn test_networking_ethernet_only_and_system_admin_utilities() {
        let mut rt = CmdRuntime::for_user("Darcy Reed", "C:\\Documents and Settings\\user");

        // WHOAMI /ALL -> Darcy Reed
        let who = rt.run_command("WHOAMI /ALL");
        assert_eq!(who.exit_code, 0);
        assert!(who.stdout.contains("Darcy Reed"));
        assert!(who.stdout.contains("USER INFORMATION"));
        assert!(who.stdout.contains("GROUP INFORMATION"));

        // IPCONFIG /ALL -> single vibeDOS Virtual Ethernet Adapter, ZERO Wi-Fi
        let ipc = rt.run_command("IPCONFIG /ALL");
        assert_eq!(ipc.exit_code, 0);
        assert!(ipc.stdout.contains("vibeDOS Virtual Ethernet Adapter"));
        assert!(ipc.stdout.contains("10.0.2.15"));
        assert!(!ipc.stdout.to_ascii_lowercase().contains("wi-fi"));
        assert!(!ipc.stdout.to_ascii_lowercase().contains("wireless"));

        let flush = rt.run_command("IPCONFIG /FLUSHDNS");
        assert_eq!(flush.exit_code, 0);
        assert!(flush.stdout.contains("Successfully flushed the DNS Resolver Cache."));

        // PING, TRACERT, ARP, ROUTE, NSLOOKUP
        let ping = rt.run_command("PING -n 2 10.0.2.2");
        assert_eq!(ping.exit_code, 0);
        assert!(ping.stdout.contains("Reply from 10.0.2.2"));
        assert!(ping.stdout.contains("Sent = 2, Received = 2"));

        let trace = rt.run_command("TRACERT example.com");
        assert_eq!(trace.exit_code, 0);
        assert!(trace.stdout.contains("10.0.2.2"));
        assert!(trace.stdout.contains("Trace complete."));

        let arp = rt.run_command("ARP -a");
        assert_eq!(arp.exit_code, 0);
        assert!(arp.stdout.contains("Interface: 10.0.2.15"));

        let route = rt.run_command("ROUTE PRINT");
        assert_eq!(route.exit_code, 0);
        assert!(route.stdout.contains("vibeDOS Virtual Ethernet Adapter"));
        assert!(route.stdout.contains("10.0.2.2"));

        let ns = rt.run_command("NSLOOKUP vibeos");
        assert_eq!(ns.exit_code, 0);
        assert!(ns.stdout.contains("10.0.2.15"));

        // NET START, STAT, VIEW
        let net_start = rt.run_command("NET START");
        assert_eq!(net_start.exit_code, 0);
        assert!(net_start.stdout.contains("Print Spooler"));
        let net_stat = rt.run_command("NET STAT WORKSTATION");
        assert_eq!(net_stat.exit_code, 0);
        assert!(net_stat.stdout.contains("Workstation Statistics"));
        let net_view = rt.run_command("NET VIEW");
        assert_eq!(net_view.exit_code, 0);
        assert!(net_view.stdout.contains("VIBEOS"));

        // SYSTEMINFO, TASKLIST /FI, WMIC, DRIVERQUERY, POWERCFG, SHUTDOWN
        let sys = rt.run_command("SYSTEMINFO");
        assert_eq!(sys.exit_code, 0);
        assert!(sys.stdout.contains("vibeDOS Virtual Ethernet Adapter"));
        assert!(sys.stdout.contains("Darcy Reed"));

        let tl = rt.run_command(r#"TASKLIST /FI "IMAGENAME eq explorer.exe" /FO LIST"#);
        assert_eq!(tl.exit_code, 0);
        assert!(tl.stdout.contains("Image Name:   explorer.exe"));
        assert!(!tl.stdout.contains("smss.exe"));

        let wmic_os = rt.run_command("WMIC OS");
        assert_eq!(wmic_os.exit_code, 0);
        assert!(wmic_os.stdout.contains("Microsoft Windows 10 Pro"));

        let wmic_cpu = rt.run_command("WMIC CPU");
        assert_eq!(wmic_cpu.exit_code, 0);
        assert!(wmic_cpu.stdout.contains("NumberOfCores"));

        let wmic_proc = rt.run_command("WMIC PROCESS");
        assert_eq!(wmic_proc.exit_code, 0);
        assert!(wmic_proc.stdout.contains("explorer.exe"));

        let wmic_cs = rt.run_command("WMIC COMPUTERSYSTEM");
        assert_eq!(wmic_cs.exit_code, 0);
        assert!(wmic_cs.stdout.contains("Darcy Reed"));

        let drv = rt.run_command("DRIVERQUERY");
        assert_eq!(drv.exit_code, 0);
        assert!(drv.stdout.contains("vibeeth"));

        let pwr = rt.run_command("POWERCFG /L");
        assert_eq!(pwr.exit_code, 0);
        assert!(pwr.stdout.contains("Balanced"));

        let sd = rt.run_command("SHUTDOWN /S /T 60");
        assert_eq!(sd.exit_code, 0);
        assert!(rt.pending_shutdown.is_some());
        let sda = rt.run_command("SHUTDOWN /A");
        assert_eq!(sda.exit_code, 0);
        assert!(rt.pending_shutdown.is_none());

        // Chaining && and || with %VAR% expansion and SET /A
        let chain = rt.run_command("SET /A X=6*7 && ECHO answer=%X% || ECHO failed");
        assert_eq!(chain.exit_code, 0);
        // Note: %X% expands before command execution per NT 5.1 cmd.exe, so test in two steps too:
        let chain2 = rt.run_command("ECHO val=%X% && TYPE missing_file_xyz.txt 2>NUL || ECHO fallback");
        // ECHO preserves ERRORLEVEL from the failed TYPE per NT 5.1 cmd.exe
        assert_eq!(chain2.exit_code, 1);
        assert!(chain2.stdout.contains("val=42"));
        assert!(chain2.stdout.contains("fallback"));
    }
}
