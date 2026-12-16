//! Cross-platform userspace autostart manager (`vibebox service <install|uninstall|status|start|stop>`).
//!
//! - Linux: manages `~/.config/systemd/user/vibeboxd.service` via `systemctl --user`, with
//!   automatic XDG autostart (`~/.config/autostart/vibeboxd.desktop`) fallback if `systemd --user`
//!   is unavailable.
//! - macOS: manages `~/Library/LaunchAgents/al.fracit.vibebox.plist` via `launchctl`.
//! - Windows: manages a logon scheduled task via `schtasks` (with HKCU Run key fallback).

use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode, Stdio};
use std::time::Duration;

use serde_json::json;

use crate::ipc::{self, IpcClient};

pub const SYSTEMD_UNIT_NAME: &str = "vibeboxd.service";
#[allow(dead_code)]
pub const LAUNCHD_LABEL: &str = "al.fracit.vibebox";
#[allow(dead_code)]
pub const WINDOWS_TASK_NAME: &str = "vibeboxd";

/// CLI entrypoint for `vibebox service <install|uninstall|status|start|stop> [--socket PATH]`.
pub fn cmd_service(args: &[String]) -> ExitCode {
	let mut action: Option<String> = None;
	let mut socket_path: Option<PathBuf> = None;
	let mut i = 0;
	while i < args.len() {
		match args[i].as_str() {
			"-h" | "--help" => {
				print_usage();
				return ExitCode::SUCCESS;
			}
			"--socket" => {
				i += 1;
				let Some(p) = args.get(i) else {
					eprintln!("vibebox service: --socket requires a path");
					return ExitCode::from(2);
				};
				socket_path = Some(PathBuf::from(p));
			}
			other => {
				if let Some(p) = other.strip_prefix("--socket=") {
					socket_path = Some(PathBuf::from(p));
				} else if action.is_none() {
					action = Some(other.to_string());
				} else {
					eprintln!("vibebox service: unexpected argument {other}");
					return ExitCode::from(2);
				}
			}
		}
		i += 1;
	}

	let Some(act) = action.as_deref() else {
		print_usage();
		return ExitCode::from(2);
	};

	let res = match act {
		"install" => install_service(socket_path.as_deref()),
		"uninstall" => uninstall_service(socket_path.as_deref()),
		"status" => status_service(socket_path.as_deref()),
		"start" => start_service(socket_path.as_deref()),
		"stop" => stop_service(socket_path.as_deref()),
		other => Err(format!("unknown action '{other}' (expected install, uninstall, status, start, or stop)")),
	};
	match res {
		Ok(msg) => {
			println!("{msg}");
			ExitCode::SUCCESS
		}
		Err(e) => {
			eprintln!("vibebox service {act}: {e}");
			ExitCode::FAILURE
		}
	}
}

fn print_usage() {
	println!(
		"usage: vibebox service <install|uninstall|status|start|stop> [--socket PATH]\n\
		  install     register userspace autostart for vibebox daemon and start it\n\
		  uninstall   stop and remove userspace autostart registration\n\
		  status      check service registration and ping the running daemon\n\
		  start       start the vibebox daemon service\n\
		  stop        stop the vibebox daemon service"
	);
}

/// Renders the Linux `systemd --user` service unit for `vibeboxd.service`.
pub fn render_systemd_unit(bin_path: &str, socket_path: Option<&str>) -> String {
	let exec_start = match socket_path {
		Some(s) => format!("{bin_path} daemon --socket {s}"),
		None => format!("{bin_path} daemon"),
	};
	format!(
		"[Unit]\n\
		Description=vibeBox headless multi-VM daemon\n\
		After=default.target\n\
		\n\
		[Service]\n\
		Type=simple\n\
		ExecStart={exec_start}\n\
		Restart=on-failure\n\
		RestartSec=2\n\
		\n\
		[Install]\n\
		WantedBy=default.target\n"
	)
}

/// Renders the Linux XDG autostart `.desktop` entry fallback.
pub fn render_xdg_desktop(bin_path: &str, socket_path: Option<&str>) -> String {
	let exec = match socket_path {
		Some(s) => format!("{bin_path} daemon --socket {s}"),
		None => format!("{bin_path} daemon"),
	};
	format!(
		"[Desktop Entry]\n\
		Type=Application\n\
		Name=vibeBox Daemon\n\
		Comment=Headless multi-VM daemon for vibeBox\n\
		Exec={exec}\n\
		Terminal=false\n\
		X-GNOME-Autostart-enabled=true\n"
	)
}

/// Renders the macOS LaunchAgent plist (`~/Library/LaunchAgents/al.fracit.vibebox.plist`).
#[allow(dead_code)]
pub fn render_launchd_plist(bin_path: &str, socket_path: Option<&str>) -> String {
	let mut args = vec![
		format!("        <string>{bin_path}</string>"),
		"        <string>daemon</string>".to_string(),
	];
	if let Some(s) = socket_path {
		args.push("        <string>--socket</string>".to_string());
		args.push(format!("        <string>{s}</string>"));
	}
	let args_xml = args.join("\n");
	format!(
		"<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n\
		<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n\
		<plist version=\"1.0\">\n\
		<dict>\n\
		    <key>Label</key>\n\
		    <string>{LAUNCHD_LABEL}</string>\n\
		    <key>ProgramArguments</key>\n\
		    <array>\n\
		{args_xml}\n\
		    </array>\n\
		    <key>RunAtLoad</key>\n\
		    <true/>\n\
		    <key>KeepAlive</key>\n\
		    <true/>\n\
		</dict>\n\
		</plist>\n"
	)
}

/// Builds the `schtasks` argument vector for Windows logon autostart.
#[allow(dead_code)]
pub fn render_windows_schtasks_args(bin_path: &str, socket_path: Option<&str>) -> Vec<String> {
	let tr = match socket_path {
		Some(s) => format!("\"{bin_path}\" daemon --socket \"{s}\""),
		None => format!("\"{bin_path}\" daemon"),
	};
	vec![
		"/Create".into(),
		"/SC".into(),
		"ONLOGON".into(),
		"/TN".into(),
		WINDOWS_TASK_NAME.into(),
		"/TR".into(),
		tr,
		"/F".into(),
	]
}

fn current_bin_str() -> Result<String, String> {
	let exe = std::env::current_exe().map_err(|e| format!("current_exe: {e}"))?;
	Ok(exe.display().to_string())
}

fn home_dir() -> Result<PathBuf, String> {
	std::env::var_os("HOME")
		.or_else(|| std::env::var_os("USERPROFILE"))
		.map(PathBuf::from)
		.ok_or_else(|| "HOME / USERPROFILE environment variable is not set".into())
}

#[cfg(target_os = "linux")]
fn systemd_unit_path() -> Result<PathBuf, String> {
	Ok(home_dir()?.join(".config/systemd/user").join(SYSTEMD_UNIT_NAME))
}

#[cfg(target_os = "linux")]
fn xdg_autostart_path() -> Result<PathBuf, String> {
	Ok(home_dir()?.join(".config/autostart/vibeboxd.desktop"))
}

#[cfg(target_os = "linux")]
fn systemd_user_available() -> bool {
	Command::new("systemctl")
		.args(["--user", "show-environment"])
		.stdin(Stdio::null())
		.stdout(Stdio::null())
		.stderr(Stdio::null())
		.status()
		.map(|s| s.success())
		.unwrap_or(false)
}

fn install_service(socket_path: Option<&Path>) -> Result<String, String> {
	let bin = current_bin_str()?;
	let sock_str = socket_path.map(|p| p.display().to_string());

	#[cfg(target_os = "linux")]
	{
		let unit_path = systemd_unit_path()?;
		if let Some(parent) = unit_path.parent() {
			std::fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", parent.display()))?;
		}
		std::fs::write(&unit_path, render_systemd_unit(&bin, sock_str.as_deref()))
			.map_err(|e| format!("write {}: {e}", unit_path.display()))?;

		if systemd_user_available() {
			let _ = Command::new("systemctl").args(["--user", "daemon-reload"]).status();
			let st = Command::new("systemctl")
				.args(["--user", "enable", "--now", SYSTEMD_UNIT_NAME])
				.status()
				.map_err(|e| format!("systemctl enable: {e}"))?;
			if st.success() {
				return Ok(format!(
					"installed and started systemd user service: {}",
					unit_path.display()
				));
			}
		}

		// Fallback to XDG autostart desktop entry when systemd --user is inactive.
		let xdg_path = xdg_autostart_path()?;
		if let Some(parent) = xdg_path.parent() {
			std::fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", parent.display()))?;
		}
		std::fs::write(&xdg_path, render_xdg_desktop(&bin, sock_str.as_deref()))
			.map_err(|e| format!("write {}: {e}", xdg_path.display()))?;
		let sock = socket_path
			.map(PathBuf::from)
			.unwrap_or_else(ipc::default_socket_path);
		let _ = ipc::connect_or_autospawn(&sock, Duration::from_secs(3))?;
		Ok(format!(
			"systemd --user unavailable; installed XDG autostart ({}) and started daemon at {}",
			xdg_path.display(),
			sock.display()
		))
	}

	#[cfg(target_os = "macos")]
	{
		let plist_path = home_dir()?
			.join("Library/LaunchAgents")
			.join(format!("{LAUNCHD_LABEL}.plist"));
		if let Some(parent) = plist_path.parent() {
			std::fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", parent.display()))?;
		}
		std::fs::write(&plist_path, render_launchd_plist(&bin, sock_str.as_deref()))
			.map_err(|e| format!("write {}: {e}", plist_path.display()))?;
		let _ = Command::new("launchctl")
			.args(["unload", "-w", &plist_path.display().to_string()])
			.status();
		let st = Command::new("launchctl")
			.args(["load", "-w", &plist_path.display().to_string()])
			.status()
			.map_err(|e| format!("launchctl load: {e}"))?;
		if !st.success() {
			return Err(format!("launchctl load exited with {st}"));
		}
		Ok(format!("installed and loaded LaunchAgent: {}", plist_path.display()))
	}

	#[cfg(target_os = "windows")]
	{
		let args = render_windows_schtasks_args(&bin, sock_str.as_deref());
		let st = Command::new("schtasks").args(&args).status();
		if st.is_ok_and(|s| s.success()) {
			return Ok(format!("installed Windows Task Scheduler logon task '{WINDOWS_TASK_NAME}'"));
		}
		let run_cmd = match sock_str {
			Some(s) => format!("\"{bin}\" daemon --socket \"{s}\""),
			None => format!("\"{bin}\" daemon"),
		};
		let reg = Command::new("reg")
			.args([
				"add",
				r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
				"/v",
				WINDOWS_TASK_NAME,
				"/t",
				"REG_SZ",
				"/d",
				&run_cmd,
				"/f",
			])
			.status()
			.map_err(|e| format!("reg add: {e}"))?;
		if !reg.success() {
			return Err("both schtasks and HKCU Run registration failed".into());
		}
		Ok(format!("installed Windows HKCU Run entry '{WINDOWS_TASK_NAME}'"))
	}

	#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
	{
		let _ = (bin, sock_str);
		Err("service install is not supported on this OS".into())
	}
}

fn uninstall_service(socket_path: Option<&Path>) -> Result<String, String> {
	let _ = stop_service(socket_path);

	#[cfg(target_os = "linux")]
	{
		if systemd_user_available() {
			let _ = Command::new("systemctl")
				.args(["--user", "disable", "--now", SYSTEMD_UNIT_NAME])
				.status();
		}
		let unit = systemd_unit_path()?;
		let _ = std::fs::remove_file(&unit);
		let xdg = xdg_autostart_path()?;
		let _ = std::fs::remove_file(&xdg);
		if systemd_user_available() {
			let _ = Command::new("systemctl").args(["--user", "daemon-reload"]).status();
		}
		Ok("uninstalled vibeboxd user service and XDG autostart entry".into())
	}

	#[cfg(target_os = "macos")]
	{
		let plist_path = home_dir()?
			.join("Library/LaunchAgents")
			.join(format!("{LAUNCHD_LABEL}.plist"));
		let _ = Command::new("launchctl")
			.args(["unload", "-w", &plist_path.display().to_string()])
			.status();
		let _ = std::fs::remove_file(&plist_path);
		Ok(format!("uninstalled LaunchAgent: {}", plist_path.display()))
	}

	#[cfg(target_os = "windows")]
	{
		let _ = Command::new("schtasks")
			.args(["/Delete", "/TN", WINDOWS_TASK_NAME, "/F"])
			.status();
		let _ = Command::new("reg")
			.args([
				"delete",
				r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
				"/v",
				WINDOWS_TASK_NAME,
				"/f",
			])
			.status();
		Ok(format!("uninstalled Windows autostart '{WINDOWS_TASK_NAME}'"))
	}

	#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
	{
		Err("service uninstall is not supported on this OS".into())
	}
}

fn status_service(socket_path: Option<&Path>) -> Result<String, String> {
	let sock = socket_path
		.map(PathBuf::from)
		.unwrap_or_else(ipc::default_socket_path);
	let ping_info = match IpcClient::connect(&sock).and_then(|mut c| c.ping()) {
		Ok(v) => format!(
			"running (pid={}, vms={}, uptime={}s)",
			v["pid"], v["vm_count"], v["uptime_secs"]
		),
		Err(_) => "stopped".to_string(),
	};

	#[cfg(target_os = "linux")]
	{
		let unit_exists = systemd_unit_path().map(|p| p.is_file()).unwrap_or(false);
		let xdg_exists = xdg_autostart_path().map(|p| p.is_file()).unwrap_or(false);
		let sysd_state = if systemd_user_available() {
			Command::new("systemctl")
				.args(["--user", "is-active", SYSTEMD_UNIT_NAME])
				.output()
				.ok()
				.map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
				.unwrap_or_else(|| "unknown".into())
		} else {
			"unavailable".into()
		};
		Ok(format!(
			"vibeboxd: {ping_info}\n  socket: {}\n  systemd unit installed: {unit_exists} (state: {sysd_state})\n  xdg autostart installed: {xdg_exists}",
			sock.display()
		))
	}

	#[cfg(not(target_os = "linux"))]
	{
		Ok(format!("vibeboxd: {ping_info}\n  socket: {}", sock.display()))
	}
}

fn start_service(socket_path: Option<&Path>) -> Result<String, String> {
	#[cfg(target_os = "linux")]
	{
		if systemd_user_available() && systemd_unit_path().map(|p| p.is_file()).unwrap_or(false) {
			let st = Command::new("systemctl")
				.args(["--user", "start", SYSTEMD_UNIT_NAME])
				.status()
				.map_err(|e| format!("systemctl start: {e}"))?;
			if st.success() {
				return Ok(format!("started {SYSTEMD_UNIT_NAME}"));
			}
		}
	}
	let sock = socket_path
		.map(PathBuf::from)
		.unwrap_or_else(ipc::default_socket_path);
	let _ = ipc::connect_or_autospawn(&sock, Duration::from_secs(3))?;
	Ok(format!("started vibebox daemon at {}", sock.display()))
}

fn stop_service(socket_path: Option<&Path>) -> Result<String, String> {
	#[cfg(target_os = "linux")]
	{
		if systemd_user_available() && systemd_unit_path().map(|p| p.is_file()).unwrap_or(false) {
			let _ = Command::new("systemctl")
				.args(["--user", "stop", SYSTEMD_UNIT_NAME])
				.status();
		}
	}
	let sock = socket_path
		.map(PathBuf::from)
		.unwrap_or_else(ipc::default_socket_path);
	if let Ok(mut client) = IpcClient::connect(&sock) {
		let _ = client.call("daemon_shutdown", json!({}));
		return Ok(format!("stopped vibebox daemon at {}", sock.display()));
	}
	Ok("vibebox daemon was not running".into())
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn systemd_unit_generation() {
		let unit = render_systemd_unit("/usr/local/bin/vibebox", None);
		assert!(unit.contains("ExecStart=/usr/local/bin/vibebox daemon\n"));
		assert!(unit.contains("WantedBy=default.target"));

		let unit_sock = render_systemd_unit("/usr/local/bin/vibebox", Some("/run/user/1000/v.sock"));
		assert!(unit_sock.contains("ExecStart=/usr/local/bin/vibebox daemon --socket /run/user/1000/v.sock\n"));
	}

	#[test]
	fn xdg_desktop_generation() {
		let desk = render_xdg_desktop("/usr/local/bin/vibebox", None);
		assert!(desk.contains("[Desktop Entry]"));
		assert!(desk.contains("Exec=/usr/local/bin/vibebox daemon\n"));
	}

	#[test]
	fn launchd_plist_generation() {
		let plist = render_launchd_plist("/usr/local/bin/vibebox", Some("/tmp/vb.sock"));
		assert!(plist.contains("<string>al.fracit.vibebox</string>"));
		assert!(plist.contains("<key>RunAtLoad</key>"));
		assert!(plist.contains("<key>KeepAlive</key>"));
		assert!(plist.contains("<string>--socket</string>"));
		assert!(plist.contains("<string>/tmp/vb.sock</string>"));
	}

	#[test]
	fn windows_schtasks_args_generation() {
		let args = render_windows_schtasks_args(r"C:\vibebox\vibebox.exe", None);
		assert!(args.contains(&"/Create".to_string()));
		assert!(args.contains(&"ONLOGON".to_string()));
		assert!(args.contains(&"vibeboxd".to_string()));
	}
}
