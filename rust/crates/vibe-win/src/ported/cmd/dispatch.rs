//! Command table lookup, I/O redirection, and AST dispatcher for NT 5.1 `cmd.exe`.
//!
//! Ported 1:1 from `NT/base/cmd/ctable.h`, `NT/base/cmd/cmd.c`, and `NT/base/cmd/cop.c`.

use super::builtins;
use super::parser::{
    expand_delayed_vars, strip_quotes, Node, RedirElem, RedirOp, STDERR_HANDLE, STDIN_HANDLE,
    STDOUT_HANDLE,
};
use super::{CmdFs, CmdShell};

// PORT-REF: cmd.exe:cmd.h:NOFLAGS
pub const NOFLAGS: u8 = 0;
pub const CHECKDRIVES: u8 = 1;
pub const NOSWITCHES: u8 = 2;
pub const EXTENSCMD: u8 = 4;

/// Builtin command handler signature.
// PORT-REF: cmd.exe:ctable.h:ocentry
pub type CmdHandler<F> = fn(&mut CmdShell<F>, &str) -> i32;

/// Single entry in the NT 5.1 `JumpTable` (`CmdTable`).
// PORT-REF: cmd.exe:ctable.h:ocentry
pub struct CmdEntry<F: CmdFs> {
    pub name: &'static str,
    pub func: CmdHandler<F>,
    pub flags: u8,
    pub help: &'static str,
}

impl<F: CmdFs> Clone for CmdEntry<F> {
    fn clone(&self) -> Self {
        *self
    }
}

impl<F: CmdFs> Copy for CmdEntry<F> {}

/// Exact NT 5.1 `JumpTable` ordering from `ctable.h`.
// PORT-REF: cmd.exe:ctable.h:JumpTable
pub fn cmd_table<F: CmdFs>() -> [CmdEntry<F>; 39] {
    [
        CmdEntry { name: "DIR", func: builtins::e_directory, flags: NOFLAGS, help: "Displays a list of files and subdirectories in a directory." },
        CmdEntry { name: "ERASE", func: builtins::e_delete, flags: NOFLAGS, help: "Deletes one or more files." },
        CmdEntry { name: "DEL", func: builtins::e_delete, flags: NOFLAGS, help: "Deletes one or more files." },
        CmdEntry { name: "TYPE", func: builtins::e_type, flags: NOSWITCHES, help: "Displays the contents of a text file or files." },
        CmdEntry { name: "COPY", func: builtins::e_copy, flags: CHECKDRIVES, help: "Copies one or more files to another location." },
        CmdEntry { name: "CD", func: builtins::e_chdir, flags: CHECKDRIVES, help: "Displays the name of or changes the current directory." },
        CmdEntry { name: "CHDIR", func: builtins::e_chdir, flags: CHECKDRIVES, help: "Displays the name of or changes the current directory." },
        CmdEntry { name: "RENAME", func: builtins::e_rename, flags: CHECKDRIVES | NOSWITCHES, help: "Renames a file or files." },
        CmdEntry { name: "REN", func: builtins::e_rename, flags: CHECKDRIVES | NOSWITCHES, help: "Renames a file or files." },
        CmdEntry { name: "ECHO", func: builtins::e_echo, flags: NOFLAGS, help: "Displays messages, or turns command-echoing on or off." },
        CmdEntry { name: "SET", func: builtins::e_set, flags: NOFLAGS, help: "Displays, sets, or removes cmd.exe environment variables." },
        CmdEntry { name: "PAUSE", func: builtins::e_pause, flags: NOFLAGS, help: "Suspends processing of a batch program and displays the message." },
        CmdEntry { name: "DATE", func: builtins::e_date, flags: NOFLAGS, help: "Displays or sets the date." },
        CmdEntry { name: "TIME", func: builtins::e_time, flags: NOFLAGS, help: "Displays or sets the system time." },
        CmdEntry { name: "PROMPT", func: builtins::e_prompt, flags: NOFLAGS, help: "Changes the cmd.exe command prompt." },
        CmdEntry { name: "MD", func: builtins::e_mkdir, flags: NOSWITCHES, help: "Creates a directory." },
        CmdEntry { name: "MKDIR", func: builtins::e_mkdir, flags: NOSWITCHES, help: "Creates a directory." },
        CmdEntry { name: "RD", func: builtins::e_rmdir, flags: NOFLAGS, help: "Removes (deletes) a directory." },
        CmdEntry { name: "RMDIR", func: builtins::e_rmdir, flags: NOFLAGS, help: "Removes (deletes) a directory." },
        CmdEntry { name: "PATH", func: builtins::e_path, flags: NOFLAGS, help: "Displays or sets a search path for executable files." },
        CmdEntry { name: "GOTO", func: builtins::e_goto, flags: NOFLAGS, help: "Directs cmd.exe to a labeled line in a batch program." },
        CmdEntry { name: "SHIFT", func: builtins::e_shift, flags: NOFLAGS, help: "Changes the position of replaceable parameters in a batch file." },
        CmdEntry { name: "CLS", func: builtins::e_cls, flags: NOSWITCHES, help: "Clears the screen." },
        CmdEntry { name: "CALL", func: builtins::e_call, flags: NOFLAGS, help: "Calls one batch program from another." },
        CmdEntry { name: "VERIFY", func: builtins::e_verify, flags: NOSWITCHES, help: "Tells cmd.exe whether to verify that your files are written correctly to a disk." },
        CmdEntry { name: "VER", func: builtins::e_version, flags: NOSWITCHES, help: "Displays the Windows version." },
        CmdEntry { name: "VOL", func: builtins::e_volume, flags: NOSWITCHES, help: "Displays the disk volume label and serial number, if they exist." },
        CmdEntry { name: "EXIT", func: builtins::e_exit, flags: NOFLAGS, help: "Quits the CMD.EXE program (command interpreter) or the current batch script." },
        CmdEntry { name: "SETLOCAL", func: builtins::e_setlocal, flags: NOFLAGS, help: "Begins localization of environment changes in a batch file." },
        CmdEntry { name: "ENDLOCAL", func: builtins::e_endlocal, flags: NOFLAGS, help: "Ends localization of environment changes in a batch file." },
        CmdEntry { name: "TITLE", func: builtins::e_title, flags: NOFLAGS, help: "Sets the window title for a command prompt window." },
        CmdEntry { name: "MOVE", func: builtins::e_move, flags: CHECKDRIVES, help: "Moves files and renames files and directories." },
        CmdEntry { name: "PUSHD", func: builtins::e_pushd, flags: CHECKDRIVES | NOSWITCHES, help: "Stores the current directory for use by the POPD command, then changes to the specified directory." },
        CmdEntry { name: "POPD", func: builtins::e_popd, flags: CHECKDRIVES | NOSWITCHES, help: "Changes to the directory stored by the PUSHD command." },
        CmdEntry { name: "BREAK", func: builtins::e_break, flags: NOFLAGS, help: "Sets or Clears Extended CTRL+C checking on DOS system." },
        CmdEntry { name: "ASSOC", func: builtins::e_assoc, flags: EXTENSCMD, help: "Displays or modifies file extension associations." },
        CmdEntry { name: "FTYPE", func: builtins::e_ftype, flags: EXTENSCMD, help: "Displays or modifies file types used in file extension associations." },
        CmdEntry { name: "COLOR", func: builtins::e_color, flags: EXTENSCMD, help: "Sets the default console foreground and background colors." },
        CmdEntry { name: "HELP", func: builtins::e_help, flags: NOFLAGS, help: "Provides help information for Windows commands." },
    ]
}

/// Built-in Windows system utility table (`ipconfig`, `tasklist`, `taskkill`, `whoami`, `hostname`).
pub fn sys_cmd_table<F: CmdFs>() -> [CmdEntry<F>; 5] {
    [
        CmdEntry { name: "IPCONFIG", func: builtins::e_ipconfig, flags: NOFLAGS, help: "Displays all current TCP/IP network configuration values." },
        CmdEntry { name: "TASKLIST", func: builtins::e_tasklist, flags: NOFLAGS, help: "Displays a list of currently running processes on the local machine." },
        CmdEntry { name: "TASKKILL", func: builtins::e_taskkill, flags: NOFLAGS, help: "Terminates tasks by process id (PID) or image name." },
        CmdEntry { name: "WHOAMI", func: builtins::e_whoami, flags: NOFLAGS, help: "Displays user, group and privileges information for the current user." },
        CmdEntry { name: "HOSTNAME", func: builtins::e_hostname, flags: NOFLAGS, help: "Prints the name of the current host." },
    ]
}

/// Split `cmdline` into internal command name and any attached suffix (e.g. `ECHO.hi`, `CD..`, `DIR/B`).
// PORT-REF: cmd.exe:cmd.c:FindCmd
pub fn find_cmd<F: CmdFs>(
    cmdline: &str,
    extensions: bool,
) -> Option<(CmdEntry<F>, String)> {
    let trimmed = cmdline.trim();
    if trimmed.is_empty() {
        return None;
    }

    // Match longest prefix up to a command-name terminator (`.`, `:`, `/`, `\`, `+`, `[`, `]`, `"`, `=`).
    let split_idx = trimmed
        .find(|c: char| matches!(c, '.' | ':' | '/' | '\\' | '+' | '[' | ']' | '"' | '='))
        .unwrap_or(trimmed.len());
    let head = &trimmed[..split_idx];
    let tail = &trimmed[split_idx..];

    for entry in cmd_table::<F>() {
        if (entry.flags & EXTENSCMD) != 0 && !extensions {
            continue;
        }
        if entry.name.eq_ignore_ascii_case(head) {
            return Some((entry, tail.to_string()));
        }
    }
    for entry in sys_cmd_table::<F>() {
        if entry.name.eq_ignore_ascii_case(head) {
            return Some((entry, tail.to_string()));
        }
    }
    None
}

/// Saved I/O redirection context for `SetRedir` / `ResetRedir`.
// PORT-REF: cmd.exe:cmd.c:SetRedir
struct RedirGuard {
    saved_stdout: String,
    saved_stderr: String,
    saved_stdin: Option<String>,
    out_target: Option<(String, bool)>,
    err_target: Option<(String, bool)>,
    err_to_out: bool,
    out_to_err: bool,
}

impl RedirGuard {
    fn setup<F: CmdFs>(shell: &mut CmdShell<F>, redirs: &[RedirElem]) -> Result<Self, String> {
        let saved_stdout = std::mem::take(&mut shell.stdout);
        let saved_stderr = std::mem::take(&mut shell.stderr);
        let saved_stdin = shell.stdin_buf.clone();

        let mut guard = Self {
            saved_stdout,
            saved_stderr,
            saved_stdin,
            out_target: None,
            err_target: None,
            err_to_out: false,
            out_to_err: false,
        };

        for r in redirs {
            let target = strip_quotes(&r.target);
            match r.op {
                RedirOp::Input => {
                    if r.handle == STDIN_HANDLE {
                        if target.eq_ignore_ascii_case("NUL") {
                            shell.stdin_buf = Some(String::new());
                        } else {
                            let resolved = shell.resolve_path(&target);
                            match shell.fs.read_file(&resolved) {
                                Ok(bytes) => {
                                    shell.stdin_buf =
                                        Some(String::from_utf8_lossy(&bytes).into_owned());
                                }
                                Err(_) => {
                                    // Restore before returning error.
                                    shell.stdout = guard.saved_stdout;
                                    shell.stderr = guard.saved_stderr;
                                    shell.stdin_buf = guard.saved_stdin;
                                    return Err("The system cannot find the file specified.".to_string());
                                }
                            }
                        }
                    }
                }
                RedirOp::Output | RedirOp::Append => {
                    let append = r.op == RedirOp::Append;
                    if let Some(dup) = target.strip_prefix('&') {
                        if r.handle == STDERR_HANDLE && dup == "1" {
                            guard.err_to_out = true;
                        } else if r.handle == STDOUT_HANDLE && dup == "2" {
                            guard.out_to_err = true;
                        }
                    } else if r.handle == STDOUT_HANDLE {
                        guard.out_target = Some((target, append));
                    } else if r.handle == STDERR_HANDLE {
                        guard.err_target = Some((target, append));
                    }
                }
            }
        }

        Ok(guard)
    }

    // PORT-REF: cmd.exe:cmd.c:ResetRedir
    fn finish<F: CmdFs>(self, shell: &mut CmdShell<F>) {
        let mut produced_out = std::mem::take(&mut shell.stdout);
        let mut produced_err = std::mem::take(&mut shell.stderr);

        if self.err_to_out {
            produced_out.push_str(&produced_err);
            produced_err.clear();
        }
        if self.out_to_err {
            produced_err.push_str(&produced_out);
            produced_out.clear();
        }

        shell.stdout = self.saved_stdout;
        shell.stderr = self.saved_stderr;
        shell.stdin_buf = self.saved_stdin;

        if let Some((target, append)) = self.out_target {
            write_redir_target(shell, &target, &produced_out, append);
        } else {
            shell.stdout.push_str(&produced_out);
        }

        if let Some((target, append)) = self.err_target {
            write_redir_target(shell, &target, &produced_err, append);
        } else {
            shell.stderr.push_str(&produced_err);
        }
    }
}

fn write_redir_target<F: CmdFs>(shell: &mut CmdShell<F>, target: &str, data: &str, append: bool) {
    if target.eq_ignore_ascii_case("NUL") {
        return;
    }
    let resolved = shell.resolve_path(target);
    let mut final_bytes = Vec::new();
    if append {
        if let Ok(existing) = shell.fs.read_file(&resolved) {
            final_bytes.extend_from_slice(&existing);
        }
    }
    final_bytes.extend_from_slice(data.as_bytes());
    if shell.fs.write_file(&resolved, &final_bytes).is_err() {
        shell.write_stderr("The system cannot find the path specified.\r\n");
    }
}

/// Top-level parse tree dispatcher matching `cmd.c:Dispatch`.
// PORT-REF: cmd.exe:cmd.c:Dispatch
pub fn dispatch<F: CmdFs>(shell: &mut CmdShell<F>, node: &Node) -> i32 {
    if shell.exited || shell.goto_target.is_some() {
        return 0;
    }

    match node {
        Node::Rem { .. } => 0,
        Node::Help { topic } => builtins::e_help(shell, topic),
        Node::ComSep { lhs, rhs, .. } => e_com_sep(shell, lhs, rhs),
        Node::Or { lhs, rhs } => e_or(shell, lhs, rhs),
        Node::And { lhs, rhs } => e_and(shell, lhs, rhs),
        Node::Pipe { lhs, rhs } => e_pipe(shell, lhs, rhs),
        Node::Paren { inner, rio } => e_paren(shell, inner, rio),
        Node::Silent { inner, rio } => e_paren(shell, inner, rio),
        Node::If {
            cond,
            ifbody,
            elsebody,
        } => builtins::e_if(shell, cond, ifbody, elsebody.as_deref()),
        Node::For {
            var,
            flags,
            opts,
            arglist,
            body,
        } => builtins::e_for(shell, *var, *flags, opts.as_deref(), arglist, body),
        Node::Cmd {
            cmdline,
            argptr,
            rio,
        } => dispatch_cmd(shell, cmdline, argptr, rio),
    }
}

// PORT-REF: cmd.exe:cmd.c:FindFixAndRun
fn dispatch_cmd<F: CmdFs>(
    shell: &mut CmdShell<F>,
    cmdline: &str,
    argptr: &str,
    rio: &[RedirElem],
) -> i32 {
    let (eff_cmd, eff_args) = if shell.delayed_expansion {
        let c = expand_delayed_vars(cmdline, shell).unwrap_or_else(|_| cmdline.to_string());
        let a = expand_delayed_vars(argptr, shell).unwrap_or_else(|_| argptr.to_string());
        (c, a)
    } else {
        (cmdline.to_string(), argptr.to_string())
    };

    let guard = if !rio.is_empty() {
        match RedirGuard::setup(shell, rio) {
            Ok(g) => Some(g),
            Err(msg) => {
                shell.write_stderr(&format!("{msg}\r\n"));
                shell.last_ret_code = 1;
                return 1;
            }
        }
    } else {
        None
    };

    let rc = run_command_inner(shell, &eff_cmd, &eff_args);

    if let Some(g) = guard {
        g.finish(shell);
    }

    rc
}

fn run_command_inner<F: CmdFs>(shell: &mut CmdShell<F>, cmdline: &str, argptr: &str) -> i32 {
    let trimmed = cmdline.trim();
    if trimmed.is_empty() {
        return 0;
    }

    // Drive switch syntax: `C:` or `D:` (cmd.c:FindFixAndRun)
    if trimmed.len() == 2 && trimmed.as_bytes()[0].is_ascii_alphabetic() && trimmed.as_bytes()[1] == b':' {
        let drive = trimmed.as_bytes()[0].to_ascii_uppercase() as char;
        return shell.switch_drive(drive);
    }

    if let Some((entry, suffix)) = find_cmd::<F>(trimmed, shell.extensions) {
        let full_args = if suffix.is_empty() {
            argptr.to_string()
        } else {
            format!("{suffix}{argptr}")
        };

        // Check `/?` help request for internal commands (except ECHO which prints `/?`).
        if !entry.name.eq_ignore_ascii_case("ECHO") {
            let arg_trim = full_args.trim();
            if arg_trim == "/?" {
                return builtins::e_help(shell, entry.name);
            }
        }

        let rc = (entry.func)(shell, &full_args);
        // Most builtins update LastRetCode; `SET` / `PATH` / `PROMPT` handle their own.
        if !matches!(entry.name, "SET" | "PATH" | "PROMPT") {
            shell.last_ret_code = rc;
        }
        return rc;
    }

    // External command hook if caller installed one, otherwise NT 5.1 error message.
    if let Some(ext_rc) = shell.try_external(trimmed, argptr) {
        shell.last_ret_code = ext_rc;
        return ext_rc;
    }

    shell.write_stderr(&format!(
        "'{trimmed}' is not recognized as an internal or external command,\r\noperable program or batch file.\r\n"
    ));
    shell.last_ret_code = 9009;
    9009
}

// PORT-REF: cmd.exe:cop.c:eComSep
fn e_com_sep<F: CmdFs>(shell: &mut CmdShell<F>, lhs: &Node, rhs: &Node) -> i32 {
    let _ = dispatch(shell, lhs);
    if shell.exited || shell.goto_target.is_some() {
        return shell.last_ret_code;
    }
    dispatch(shell, rhs)
}

// PORT-REF: cmd.exe:cop.c:eOr
fn e_or<F: CmdFs>(shell: &mut CmdShell<F>, lhs: &Node, rhs: &Node) -> i32 {
    let rc = dispatch(shell, lhs);
    if rc != 0 && !shell.exited && shell.goto_target.is_none() {
        dispatch(shell, rhs)
    } else {
        rc
    }
}

// PORT-REF: cmd.exe:cop.c:eAnd
fn e_and<F: CmdFs>(shell: &mut CmdShell<F>, lhs: &Node, rhs: &Node) -> i32 {
    let rc = dispatch(shell, lhs);
    if rc == 0 && !shell.exited && shell.goto_target.is_none() {
        dispatch(shell, rhs)
    } else {
        rc
    }
}

// PORT-REF: cmd.exe:cop.c:ePipe
fn e_pipe<F: CmdFs>(shell: &mut CmdShell<F>, lhs: &Node, rhs: &Node) -> i32 {
    let saved_out = std::mem::take(&mut shell.stdout);
    let _lhs_rc = dispatch(shell, lhs);
    let piped_data = std::mem::take(&mut shell.stdout);
    shell.stdout = saved_out;

    let saved_stdin = shell.stdin_buf.replace(piped_data);
    let rhs_rc = dispatch(shell, rhs);
    shell.stdin_buf = saved_stdin;
    rhs_rc
}

// PORT-REF: cmd.exe:cop.c:eParen
fn e_paren<F: CmdFs>(shell: &mut CmdShell<F>, inner: &Node, rio: &[RedirElem]) -> i32 {
    let guard = if !rio.is_empty() {
        match RedirGuard::setup(shell, rio) {
            Ok(g) => Some(g),
            Err(msg) => {
                shell.write_stderr(&format!("{msg}\r\n"));
                shell.last_ret_code = 1;
                return 1;
            }
        }
    } else {
        None
    };

    let rc = dispatch(shell, inner);

    if let Some(g) = guard {
        g.finish(shell);
    }
    rc
}
