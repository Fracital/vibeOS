//! Shell tab-completion generator and installer for `vibebox`, `vibedos`, and `vibeos`.

use std::path::{Path, PathBuf};
use std::process::ExitCode;

const SUBCOMMANDS: &[&str] = &[
	"gui",
	"desktop",
	"list",
	"run",
	"hmr",
	"test",
	"replay",
	"watch",
	"capture-ui",
	"resnap",
	"daemon",
	"mcp",
	"service",
	"update",
	"upgrade",
	"completions",
	"aot-compile",
	"native",
	"ui",
	"bundle",
	"help",
];

const RUN_FLAGS: &[&str] = &[
	"--window",
	"--profile-view",
	"--html-ui",
	"--engine=rust",
	"--engine=kvm",
	"--engine=native",
	"--engine=legacy",
	"--engine=node",
	"--cpus",
	"--ram",
	"--vram",
	"--unrestricted",
	"--disk",
	"--vext",
	"--resize",
	"--ms",
	"--run",
	"--frames",
	"--png",
	"--save",
	"--type",
	"--key",
	"--perf",
	"--hot",
	"--rewind",
	"--interp",
	"--diff",
	"--help",
];

const UPDATE_FLAGS: &[&str] = &[
	"--check",
	"--force",
	"--base-url",
	"--no-service",
	"--no-desktop",
	"--desktop",
	"--clear-cache",
	"--help",
];

const SERVICE_SUBS: &[&str] = &["install", "uninstall", "status", "start", "stop"];
const TEST_TARGETS: &[&str] = &["all", "rust", "win", "kernel", "jit", "dev", "hot", "ts", "ui", "replays"];
const REPLAY_SUBS: &[&str] = &["verify", "list", "generate"];
const SHELLS: &[&str] = &["bash", "zsh", "fish"];

fn preset_names() -> Vec<&'static str> {
	crate::PRESETS.iter().map(|p| p.name).collect()
}

pub fn bash_script() -> String {
	let subs = SUBCOMMANDS.join(" ");
	let presets = preset_names().join(" ");
	let run_flags = RUN_FLAGS.join(" ");
	let update_flags = UPDATE_FLAGS.join(" ");
	let service_subs = SERVICE_SUBS.join(" ");
	let test_targets = TEST_TARGETS.join(" ");
	let replay_subs = REPLAY_SUBS.join(" ");
	let shells = SHELLS.join(" ");
	format!(
		r#"# bash completion for vibebox, vibedos, and vibeos
_vibebox_complete() {{
    local cur prev cmd
    cur="${{COMP_WORDS[COMP_CWORD]}}"
    prev="${{COMP_WORDS[COMP_CWORD-1]}}"
    cmd="${{COMP_WORDS[1]}}"

    if [[ $COMP_CWORD -eq 1 ]]; then
        if [[ "${{COMP_WORDS[0]##*/}}" == "vibedos" ]]; then
            COMPREPLY=( $(compgen -W "{subs} {presets}" -- "$cur") )
        else
            COMPREPLY=( $(compgen -W "{subs}" -- "$cur") )
        fi
        return 0
    fi

    case "$cmd" in
        run|hmr|aot-compile|gui|capture-ui|resnap)
            if [[ "$cur" == -* ]]; then
                COMPREPLY=( $(compgen -W "{run_flags}" -- "$cur") )
            else
                COMPREPLY=( $(compgen -W "{presets}" -- "$cur") )
            fi
            ;;
        update|upgrade)
            COMPREPLY=( $(compgen -W "{update_flags}" -- "$cur") )
            ;;
        service)
            COMPREPLY=( $(compgen -W "{service_subs}" -- "$cur") )
            ;;
        test)
            COMPREPLY=( $(compgen -W "{test_targets}" -- "$cur") )
            ;;
        replay)
            COMPREPLY=( $(compgen -W "{replay_subs}" -- "$cur") )
            ;;
        completions)
            COMPREPLY=( $(compgen -W "{shells} --install" -- "$cur") )
            ;;
        *)
            if [[ "${{COMP_WORDS[0]##*/}}" == "vibedos" ]]; then
                COMPREPLY=( $(compgen -W "{run_flags} {presets}" -- "$cur") )
            fi
            ;;
    esac
}}
complete -o default -F _vibebox_complete vibebox vibedos vibeos
"#
	)
}

pub fn zsh_script() -> String {
	let subs = SUBCOMMANDS.join(" ");
	let presets = preset_names().join(" ");
	let run_flags = RUN_FLAGS.join(" ");
	let update_flags = UPDATE_FLAGS.join(" ");
	let service_subs = SERVICE_SUBS.join(" ");
	let test_targets = TEST_TARGETS.join(" ");
	let replay_subs = REPLAY_SUBS.join(" ");
	let shells = SHELLS.join(" ");
	format!(
		r#"#compdef vibebox vibedos vibeos
_vibebox() {{
    local -a subcmds presets run_flags update_flags service_subs test_targets replay_subs shells
    subcmds=({subs})
    presets=({presets})
    run_flags=({run_flags})
    update_flags=({update_flags})
    service_subs=({service_subs})
    test_targets=({test_targets})
    replay_subs=({replay_subs})
    shells=({shells} --install)

    if (( CURRENT == 2 )); then
        if [[ "${{words[1]:t}}" == "vibedos" ]]; then
            _describe 'command or preset' subcmds
            _describe 'preset' presets
        else
            _describe 'command' subcmds
        fi
        return
    fi

    case "${{words[2]}}" in
        run|hmr|aot-compile|gui|capture-ui|resnap)
            _describe 'preset' presets
            _describe 'option' run_flags
            ;;
        update|upgrade)
            _describe 'option' update_flags
            ;;
        service)
            _describe 'service action' service_subs
            ;;
        test)
            _describe 'test target' test_targets
            ;;
        replay)
            _describe 'replay action' replay_subs
            ;;
        completions)
            _describe 'shell' shells
            ;;
    esac
}}
_vibebox "$@"
"#
	)
}

pub fn fish_script() -> String {
	let mut out = String::from("# fish completion for vibebox, vibedos, and vibeos\n");
	let presets = preset_names().join(" ");
	let subs = SUBCOMMANDS.join(" ");
	for bin in ["vibebox", "vibedos", "vibeos"] {
		out.push_str(&format!(
			"complete -c {bin} -n '__fish_use_subcommand' -a '{subs}'\n"
		));
		if bin == "vibedos" {
			out.push_str(&format!(
				"complete -c {bin} -n '__fish_use_subcommand' -a '{presets}'\n"
			));
		}
		out.push_str(&format!(
			"complete -c {bin} -n '__fish_seen_subcommand_from run hmr aot-compile gui capture-ui resnap' -a '{presets}'\n"
		));
		out.push_str(&format!(
			"complete -c {bin} -n '__fish_seen_subcommand_from update upgrade' -a '{}'\n",
			UPDATE_FLAGS.join(" ")
		));
		out.push_str(&format!(
			"complete -c {bin} -n '__fish_seen_subcommand_from service' -a '{}'\n",
			SERVICE_SUBS.join(" ")
		));
		out.push_str(&format!(
			"complete -c {bin} -n '__fish_seen_subcommand_from test' -a '{}'\n",
			TEST_TARGETS.join(" ")
		));
		out.push_str(&format!(
			"complete -c {bin} -n '__fish_seen_subcommand_from replay' -a '{}'\n",
			REPLAY_SUBS.join(" ")
		));
		out.push_str(&format!(
			"complete -c {bin} -n '__fish_seen_subcommand_from completions' -a '{} --install'\n",
			SHELLS.join(" ")
		));
	}
	out
}

fn write_file(path: &Path, content: &str) -> Result<(), String> {
	if let Some(parent) = path.parent() {
		std::fs::create_dir_all(parent)
			.map_err(|e| format!("cannot create {}: {e}", parent.display()))?;
	}
	std::fs::write(path, content).map_err(|e| format!("cannot write {}: {e}", path.display()))
}

pub fn install_completions() -> Result<(), String> {
	let home = PathBuf::from(std::env::var_os("HOME").unwrap_or_default());
	let data_home = std::env::var_os("XDG_DATA_HOME")
		.map(PathBuf::from)
		.unwrap_or_else(|| home.join(".local/share"));
	let config_home = std::env::var_os("XDG_CONFIG_HOME")
		.map(PathBuf::from)
		.unwrap_or_else(|| home.join(".config"));

	let bash = bash_script();
	let bash_dir = data_home.join("bash-completion/completions");
	for name in ["vibebox", "vibedos", "vibeos"] {
		write_file(&bash_dir.join(name), &bash)?;
	}

	let zsh = zsh_script();
	let zsh_dir = data_home.join("zsh/site-functions");
	write_file(&zsh_dir.join("_vibebox"), &zsh)?;

	let fish = fish_script();
	let fish_dir = config_home.join("fish/completions");
	for name in ["vibebox.fish", "vibedos.fish", "vibeos.fish"] {
		write_file(&fish_dir.join(name), &fish)?;
	}

	println!(
		"[vibebox] installed shell completions in:\n  bash: {}\n  zsh:  {}\n  fish: {}",
		bash_dir.display(),
		zsh_dir.display(),
		fish_dir.display()
	);
	Ok(())
}

pub fn cmd_completions(args: &[String]) -> ExitCode {
	match args.first().map(String::as_str) {
		Some("bash") => {
			print!("{}", bash_script());
			ExitCode::SUCCESS
		}
		Some("zsh") => {
			print!("{}", zsh_script());
			ExitCode::SUCCESS
		}
		Some("fish") => {
			print!("{}", fish_script());
			ExitCode::SUCCESS
		}
		Some("--install" | "install") => match install_completions() {
			Ok(()) => ExitCode::SUCCESS,
			Err(e) => {
				eprintln!("vibebox completions: {e}");
				ExitCode::FAILURE
			}
		},
		Some("-h" | "--help" | "help") => {
			println!(
				"usage: vibebox completions <bash|zsh|fish|--install>\n\
				  print shell tab-completion script for vibebox, vibedos, and vibeos, or\n\
				  pass --install to write bash, zsh, and fish completions into your user dirs."
			);
			ExitCode::SUCCESS
		}
		_ => {
			eprintln!("usage: vibebox completions <bash|zsh|fish|--install>");
			ExitCode::from(2)
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn completions_include_presets_and_subcommands() {
		let b = bash_script();
		assert!(b.contains("winxp-x64"));
		assert!(b.contains("update"));
		assert!(b.contains("complete -o default -F _vibebox_complete vibebox vibedos vibeos"));
		let z = zsh_script();
		assert!(z.starts_with("#compdef vibebox vibedos vibeos"));
		assert!(z.contains("winxp-x64"));
		let f = fish_script();
		assert!(f.contains("complete -c vibedos"));
		assert!(f.contains("winxp-x64"));
	}
}
