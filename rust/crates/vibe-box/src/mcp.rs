//! Native MCP JSON-RPC 2.0 server over stdio (`vibebox mcp [--socket PATH]`).
//!
//! Protocol notes:
//! - Reads newline-delimited JSON-RPC 2.0 messages from stdin.
//! - Writes strictly JSON-RPC 2.0 responses to stdout (never logs to stdout; all diagnostics
//!   go to stderr).
//! - Lazily connects to `vibebox daemon` on the configured socket, auto-spawning the daemon
//!   in the background if the socket is absent and waiting up to 3 seconds for it to come up.

use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::time::Duration;

use serde_json::{Value, json};

use crate::ipc::{self, IpcClient};

const MCP_PROTOCOL_VERSION: &str = "2024-11-05";
const AUTOSPAWN_WAIT: Duration = Duration::from_secs(3);

/// CLI entrypoint for `vibebox mcp [--socket PATH]`.
pub fn cmd_mcp(args: &[String]) -> ExitCode {
	let mut socket_path: Option<PathBuf> = None;
	let mut i = 0;
	while i < args.len() {
		match args[i].as_str() {
			"-h" | "--help" => {
				eprintln!(
					"usage: vibebox mcp [--socket PATH]\n\
					  Start the MCP JSON-RPC 2.0 server over stdio backed by vibebox daemon."
				);
				return ExitCode::SUCCESS;
			}
			"--socket" => {
				i += 1;
				let Some(p) = args.get(i) else {
					eprintln!("vibebox mcp: --socket requires a path");
					return ExitCode::from(2);
				};
				socket_path = Some(PathBuf::from(p));
			}
			other => {
				if let Some(p) = other.strip_prefix("--socket=") {
					socket_path = Some(PathBuf::from(p));
				} else {
					eprintln!("vibebox mcp: unknown option {other}");
					return ExitCode::from(2);
				}
			}
		}
		i += 1;
	}

	let sock = socket_path.unwrap_or_else(ipc::default_socket_path);
	let stdin = io::stdin();
	let stdout = io::stdout();
	let mut reader = io::BufReader::new(stdin.lock());
	let mut writer = stdout.lock();
	match serve_stdio(&mut reader, &mut writer, &sock) {
		Ok(()) => ExitCode::SUCCESS,
		Err(e) => {
			eprintln!("vibebox mcp: {e}");
			ExitCode::FAILURE
		}
	}
}

/// Processes MCP JSON-RPC 2.0 messages line-by-line until EOF.
pub fn serve_stdio<R: BufRead, W: Write>(
	reader: &mut R,
	writer: &mut W,
	socket_path: &Path,
) -> Result<(), String> {
	let mut client: Option<IpcClient> = None;
	let mut line = String::new();
	loop {
		line.clear();
		let n = reader
			.read_line(&mut line)
			.map_err(|e| format!("stdin read error: {e}"))?;
		if n == 0 {
			break;
		}
		let trimmed = line.trim();
		if trimmed.is_empty() {
			continue;
		}
		let msg: Value = match serde_json::from_str(trimmed) {
			Ok(v) => v,
			Err(e) => {
				let resp = jsonrpc_error(Value::Null, -32700, &format!("parse error: {e}"));
				write_json_line(writer, &resp)?;
				continue;
			}
		};

		if let Some(resp) = handle_mcp_message(&msg, &mut client, socket_path) {
			write_json_line(writer, &resp)?;
		}
	}
	Ok(())
}

fn write_json_line<W: Write>(writer: &mut W, val: &Value) -> Result<(), String> {
	let s = serde_json::to_string(val).map_err(|e| format!("json encode error: {e}"))?;
	writer
		.write_all(s.as_bytes())
		.and_then(|_| writer.write_all(b"\n"))
		.and_then(|_| writer.flush())
		.map_err(|e| format!("stdout write error: {e}"))
}

/// Handles one parsed MCP JSON-RPC 2.0 message. Returns `None` for notifications.
pub fn handle_mcp_message(
	msg: &Value,
	client: &mut Option<IpcClient>,
	socket_path: &Path,
) -> Option<Value> {
	let id = msg.get("id").cloned();
	let method = match msg.get("method").and_then(Value::as_str) {
		Some(m) => m,
		None => {
			return id.map(|req_id| jsonrpc_error(req_id, -32600, "invalid request: missing method"));
		}
	};

	// Notifications have no "id" and must not receive a response.
	if id.is_none() || method.starts_with("notifications/") {
		return None;
	}
	let req_id = id.unwrap();
	let params = msg.get("params").cloned().unwrap_or_else(|| json!({}));

	match method {
		"initialize" => Some(jsonrpc_result(
			req_id,
			json!({
				"protocolVersion": MCP_PROTOCOL_VERSION,
				"capabilities": {
					"tools": {}
				},
				"serverInfo": {
					"name": "vibebox",
					"version": env!("CARGO_PKG_VERSION"),
				}
			}),
		)),
		"ping" => Some(jsonrpc_result(req_id, json!({}))),
		"tools/list" => Some(jsonrpc_result(req_id, json!({ "tools": mcp_tool_definitions() }))),
		"tools/call" => {
			let Some(tool_name) = params.get("name").and_then(Value::as_str) else {
				return Some(jsonrpc_error(req_id, -32602, "tools/call requires params.name"));
			};
			let args = params
				.get("arguments")
				.cloned()
				.unwrap_or_else(|| json!({}));
			let call_res = if is_app_tool(tool_name) {
				run_app_tool(tool_name, &args)
			} else {
				call_daemon(client, socket_path, tool_name, args)
			};
			match call_res {
				Ok(result) => Some(jsonrpc_result(req_id, format_tool_result(tool_name, result))),
				Err(err) => Some(jsonrpc_result(
					req_id,
					json!({
						"content": [{ "type": "text", "text": err }],
						"isError": true
					}),
				)),
			}
		}
		other => Some(jsonrpc_error(req_id, -32601, &format!("method not found: {other}"))),
	}
}

fn call_daemon(
	client: &mut Option<IpcClient>,
	socket_path: &Path,
	method: &str,
	params: Value,
) -> Result<Value, String> {
	if client.is_none() {
		*client = Some(ipc::connect_or_autospawn(socket_path, AUTOSPAWN_WAIT)?);
	}
	let first = client.as_mut().unwrap().call(method, params.clone());
	match first {
		Ok(v) => Ok(v),
		Err(e) if e.contains("daemon closed connection") || e.contains("Broken pipe") => {
			// Reconnect once in case the daemon restarted or hot-rebuilt.
			*client = Some(ipc::connect_or_autospawn(socket_path, AUTOSPAWN_WAIT)?);
			client.as_mut().unwrap().call(method, params)
		}
		Err(e) => Err(e),
	}
}

fn is_app_tool(name: &str) -> bool {
	matches!(name, "app_list" | "app_run" | "app_verify_menu" | "app_smoke_test")
}

fn find_vibeos_root() -> PathBuf {
	if let Ok(env_root) = std::env::var("VIBEOS_ROOT") {
		let p = PathBuf::from(env_root);
		if p.join("tooling/mcp-app-runner.mjs").exists() {
			return p;
		}
	}
	if let Ok(cwd) = std::env::current_dir() {
		if cwd.join("tooling/mcp-app-runner.mjs").exists() {
			return cwd;
		}
	}
	PathBuf::from("/home/dev/src/vibeos")
}

fn find_node_bin() -> PathBuf {
	let preferred = PathBuf::from("/home/dev/.local/opt/node-v24.22.3-linux-x64/bin/node");
	if preferred.exists() {
		return preferred;
	}
	PathBuf::from("node")
}

fn run_app_tool(tool_name: &str, args: &Value) -> Result<Value, String> {
	let subcmd = match tool_name {
		"app_list" => "list",
		"app_run" => "run",
		"app_verify_menu" => "verify-menu",
		"app_smoke_test" => "smoke-test",
		other => return Err(format!("unknown app tool: {other}")),
	};
	let root = find_vibeos_root();
	let script = root.join("tooling/mcp-app-runner.mjs");
	if !script.exists() {
		return Err(format!("missing app runner script: {}", script.display()));
	}
	let node = find_node_bin();
	let args_json = serde_json::to_string(args).map_err(|e| format!("json encode error: {e}"))?;
	let output = std::process::Command::new(&node)
		.arg("--experimental-transform-types")
		.arg(&script)
		.arg(subcmd)
		.arg(&args_json)
		.env("VIBEOS_ROOT", &root)
		.output()
		.map_err(|e| format!("failed to spawn {}: {e}", node.display()))?;
	if !output.status.success() {
		let stderr = String::from_utf8_lossy(&output.stderr);
		let stdout = String::from_utf8_lossy(&output.stdout);
		return Err(format!(
			"app runner failed ({}): {}{}",
			output.status,
			stderr.trim(),
			if !stdout.trim().is_empty() { format!("\n{}", stdout.trim()) } else { String::new() }
		));
	}
	let stdout = String::from_utf8_lossy(&output.stdout);
	serde_json::from_str(stdout.trim()).map_err(|e| {
		format!(
			"invalid JSON from app runner: {e}\nraw output:\n{}",
			stdout.chars().take(1000).collect::<String>()
		)
	})
}

/// CLI entrypoint for `vibebox app <list|run|verify-menu|smoke-test> [options]`.
pub fn cmd_app(args: &[String]) -> ExitCode {
	let sub = args.first().map(String::as_str).unwrap_or("list");
	if matches!(sub, "-h" | "--help") {
		eprintln!(
			"usage: vibebox app <list|run|verify-menu|smoke-test> [options]\n\
			  list                         List bundled Win32 apps and local staging status\n\
			  run [--app-id ID] [--exe P]  Execute a real Win32 app headless via X86HleKernel\n\
			      [--frames N] [--insns N] [--wall-ms N] [--jit MODE] [--screenshot PATH] [--base64]\n\
			  verify-menu                  Audit Applications -> Games icons and extraFiles\n\
			  smoke-test [--apps A,B|all]  Run verify-menu + app runs as a pre-deploy gate"
		);
		return ExitCode::SUCCESS;
	}

	let (tool_name, payload) = match sub {
		"list" => ("app_list", json!({})),
		"verify-menu" => ("app_verify_menu", json!({})),
		"run" => {
			let mut obj = serde_json::Map::new();
			let mut i = 1;
			while i < args.len() {
				match args[i].as_str() {
					"--app-id" => {
						i += 1;
						if let Some(v) = args.get(i) { obj.insert("app_id".into(), json!(v)); }
					}
					"--exe" => {
						i += 1;
						if let Some(v) = args.get(i) { obj.insert("exe_path".into(), json!(v)); }
					}
					"--cwd" => {
						i += 1;
						if let Some(v) = args.get(i) { obj.insert("cwd".into(), json!(v)); }
					}
					"--frames" => {
						i += 1;
						if let Some(v) = args.get(i).and_then(|s| s.parse::<u64>().ok()) {
							obj.insert("frames".into(), json!(v));
						}
					}
					"--insns" => {
						i += 1;
						if let Some(v) = args.get(i).and_then(|s| s.parse::<u64>().ok()) {
							obj.insert("max_insns_per_frame".into(), json!(v));
						}
					}
					"--wall-ms" => {
						i += 1;
						if let Some(v) = args.get(i).and_then(|s| s.parse::<u64>().ok()) {
							obj.insert("max_wall_ms".into(), json!(v));
						}
					}
					"--jit" => {
						i += 1;
						if let Some(v) = args.get(i) { obj.insert("jit_tiering".into(), json!(v)); }
					}
					"--screenshot" => {
						i += 1;
						if let Some(v) = args.get(i) { obj.insert("screenshot_path".into(), json!(v)); }
					}
					"--base64" => {
						obj.insert("screenshot_format".into(), json!("base64"));
					}
					"--json" => {
						i += 1;
						if let Some(v) = args.get(i) {
							match serde_json::from_str::<Value>(v) {
								Ok(Value::Object(m)) => { obj.extend(m); }
								_ => {
									eprintln!("vibebox app run: --json requires a JSON object");
									return ExitCode::from(2);
								}
							}
						}
					}
					other if !other.starts_with('-') && !obj.contains_key("app_id") => {
						obj.insert("app_id".into(), json!(other));
					}
					other => {
						eprintln!("vibebox app run: unknown option {other}");
						return ExitCode::from(2);
					}
				}
				i += 1;
			}
			("app_run", Value::Object(obj))
		}
		"smoke-test" => {
			let mut obj = serde_json::Map::new();
			let mut i = 1;
			while i < args.len() {
				match args[i].as_str() {
					"--apps" => {
						i += 1;
						if let Some(v) = args.get(i) {
							if v == "all" {
								obj.insert("app_ids".into(), json!("all"));
							} else {
								let list: Vec<&str> = v.split(',').filter(|s| !s.is_empty()).collect();
								obj.insert("app_ids".into(), json!(list));
							}
						}
					}
					"--frames" => {
						i += 1;
						if let Some(v) = args.get(i).and_then(|s| s.parse::<u64>().ok()) {
							obj.insert("frames".into(), json!(v));
						}
					}
					other => {
						eprintln!("vibebox app smoke-test: unknown option {other}");
						return ExitCode::from(2);
					}
				}
				i += 1;
			}
			("app_smoke_test", Value::Object(obj))
		}
		other => {
			eprintln!("vibebox app: unknown subcommand {other} (expected list, run, verify-menu, smoke-test)");
			return ExitCode::from(2);
		}
	};

	match run_app_tool(tool_name, &payload) {
		Ok(val) => {
			let ok = val.get("ok").and_then(Value::as_bool).unwrap_or(true);
			println!("{}", serde_json::to_string_pretty(&val).unwrap_or_else(|_| val.to_string()));
			if ok { ExitCode::SUCCESS } else { ExitCode::FAILURE }
		}
		Err(e) => {
			eprintln!("vibebox app: {e}");
			ExitCode::FAILURE
		}
	}
}

fn format_tool_result(tool_name: &str, mut result: Value) -> Value {
	let mut content: Vec<Value> = Vec::new();
	let mut image_b64: Option<String> = None;

	if tool_name == "vm_screenshot" || tool_name == "app_run" {
		if let Some(obj) = result.as_object_mut() {
			if let Some(b64) = obj.remove("base64").and_then(|v| v.as_str().map(String::from)) {
				image_b64 = Some(b64);
			}
		}
	}

	let text = serde_json::to_string_pretty(&result).unwrap_or_else(|_| result.to_string());
	content.push(json!({ "type": "text", "text": text }));

	if let Some(b64) = image_b64 {
		content.push(json!({
			"type": "image",
			"data": b64,
			"mimeType": "image/png"
		}));
	}

	json!({ "content": content })
}

fn jsonrpc_result(id: Value, result: Value) -> Value {
	json!({
		"jsonrpc": "2.0",
		"id": id,
		"result": result
	})
}

fn jsonrpc_error(id: Value, code: i64, message: &str) -> Value {
	json!({
		"jsonrpc": "2.0",
		"id": id,
		"error": {
			"code": code,
			"message": message
		}
	})
}

/// Complete catalog of MCP tools exposed by `vibebox mcp`.
pub fn mcp_tool_definitions() -> Vec<Value> {
	let roi_schema = json!({
		"type": "object",
		"properties": {
			"x": { "type": "integer", "minimum": 0 },
			"y": { "type": "integer", "minimum": 0 },
			"w": { "type": "integer", "minimum": 1 },
			"h": { "type": "integer", "minimum": 1 }
		},
		"required": ["x", "y", "w", "h"]
	});

	vec![
		tool(
			"vm_list_presets",
			"List all built-in vibeBox VM presets and their local snapshot cache status.",
			json!({ "type": "object", "properties": {} }),
		),
		tool(
			"vm_create",
			"Create a headless ephemeral VM on its own OS thread from a preset or snapshot path.",
			json!({
				"type": "object",
				"properties": {
					"preset": { "type": "string", "description": "Built-in preset name (e.g. msdos, winxp, win98) or snapshot path." },
					"snapshot": { "type": "string", "description": "Explicit snapshot path if preset is omitted." },
					"name": { "type": "string", "description": "Optional custom VM identifier." },
					"engine": { "type": "string", "enum": ["rust", "legacy", "native"], "default": "rust" },
					"window": { "type": "boolean", "default": false },
					"cpus": { "type": "integer", "minimum": 1 },
					"ram_mb": { "type": "integer", "minimum": 4 },
					"vext": { "type": "string" },
					"disks": { "type": "array", "items": { "type": "string" } },
					"ttl_secs": { "type": "integer", "default": 900 },
					"keep_snapshot": { "type": "boolean", "default": false },
					"jit": { "type": "boolean", "default": true }
				}
			}),
		),
		tool(
			"vm_list",
			"List all active VMs managed by this daemon.",
			json!({ "type": "object", "properties": {} }),
		),
		tool(
			"vm_status",
			"Get state, resolution, IP, instructions, MIPS, FPS, halted status, frame serial, RSS, and bugcheck status for a VM.",
			vm_id_schema(json!({})),
		),
		tool(
			"vm_run",
			"Advance VM execution by real-time ms, 60 Hz frames, or instruction count, checking for BSOD/bugchecks.",
			vm_id_schema(json!({
				"ms": { "type": "integer", "minimum": 1 },
				"frames": { "type": "integer", "minimum": 1 },
				"instructions": { "type": "integer", "minimum": 1 }
			})),
		),
		tool(
			"vm_step",
			"Step VM execution by instructions, ms, or frames (alias of vm_run).",
			vm_id_schema(json!({
				"instructions": { "type": "integer", "minimum": 1 },
				"ms": { "type": "integer", "minimum": 1 },
				"frames": { "type": "integer", "minimum": 1 }
			})),
		),
		tool("vm_pause", "Mark a VM as paused.", vm_id_schema(json!({}))),
		tool("vm_resume", "Resume a paused VM.", vm_id_schema(json!({}))),
		tool("vm_reset", "Reset a VM back to its initial snapshot and clear any bugcheck state.", vm_id_schema(json!({}))),
		tool(
			"vm_destroy",
			"Destroy a VM and clean up its ephemeral snapshots (delete_snapshots defaults to true).",
			vm_id_schema(json!({
				"delete_snapshots": { "type": "boolean", "default": true }
			})),
		),
		tool(
			"vm_wait_idle",
			"Run a VM until it hits consecutive halted slices or max_ms elapses.",
			vm_id_schema(json!({
				"max_ms": { "type": "integer", "default": 5000 },
				"quiet_slices": { "type": "integer", "default": 10 }
			})),
		),
		tool(
			"vm_wait_screen_change",
			"Wait for framebuffer pixels (or an ROI) to change by at least min_diff_pct using fast in-memory RGBA diffing.",
			vm_id_schema(json!({
				"timeout_ms": { "type": "integer", "default": 5000 },
				"min_diff_pct": { "type": "number", "default": 0.5 },
				"roi": roi_schema,
				"stable_ms": { "type": "integer", "default": 0 }
			})),
		),
		tool(
			"vm_screenshot",
			"Capture the current VM framebuffer to PNG (path or inline base64 image) with optional ROI and diff against previous shot.",
			vm_id_schema(json!({
				"format": { "type": "string", "enum": ["path", "base64"], "default": "path" },
				"roi": roi_schema,
				"out_path": { "type": "string" },
				"compare_prev": { "type": "boolean", "default": false },
				"show_guest_cursor": { "type": "boolean", "default": false }
			})),
		),
		tool("vm_text_screen", "Read the VGA text buffer (useful for DOS prompts and text-mode BSODs).", vm_id_schema(json!({}))),
		tool(
			"vm_mouse_click",
			"Click at absolute guest pixel coordinates (x, y).",
			vm_id_schema(json!({
				"x": { "type": "integer" },
				"y": { "type": "integer" },
				"button": { "type": "string", "enum": ["left", "right", "middle"], "default": "left" },
				"clicks": { "type": "integer", "default": 1 },
				"hold_ms": { "type": "integer", "default": 40 }
			})),
		),
		tool(
			"vm_mouse_move",
			"Move the guest mouse cursor (absolute by default, or relative when relative=true).",
			vm_id_schema(json!({
				"x": { "type": "integer" },
				"y": { "type": "integer" },
				"buttons": { "type": "integer", "default": 0 },
				"relative": { "type": "boolean", "default": false }
			})),
		),
		tool(
			"vm_mouse_drag",
			"Drag the mouse smoothly from (from_x, from_y) to (to_x, to_y).",
			vm_id_schema(json!({
				"from_x": { "type": "integer" },
				"from_y": { "type": "integer" },
				"to_x": { "type": "integer" },
				"to_y": { "type": "integer" },
				"button": { "type": "string", "default": "left" },
				"steps": { "type": "integer", "default": 10 },
				"duration_ms": { "type": "integer", "default": 200 }
			})),
		),
		tool(
			"vm_mouse_wheel",
			"Scroll the vertical mouse wheel by notches (positive scrolls down).",
			vm_id_schema(json!({
				"notches": { "type": "integer" }
			})),
		),
		tool(
			"vm_type_text",
			"Type ASCII text into the guest (normalizing newlines to Enter) with configurable key pacing.",
			vm_id_schema(json!({
				"text": { "type": "string" },
				"pace_ms": { "type": "integer", "default": 20 }
			})),
		),
		tool(
			"vm_key_chord",
			"Send a key chord such as Win+R, Ctrl+Esc, or Ctrl+Alt+Del.",
			vm_id_schema(json!({
				"chord": { "type": "string" }
			})),
		),
		tool(
			"vm_launch_app",
			"Launch a Windows guest command via Win+R, typing the command and pressing Enter.",
			vm_id_schema(json!({
				"command": { "type": "string" },
				"wait_ms": { "type": "integer", "default": 600 }
			})),
		),
		tool(
			"vm_resize",
			"Request a live guest display resize to width x height.",
			vm_id_schema(json!({
				"width": { "type": "integer", "minimum": 320 },
				"height": { "type": "integer", "minimum": 200 },
				"wait_change_ms": { "type": "integer", "default": 500 }
			})),
		),
		tool(
			"vm_snapshot_save",
			"Save a VDS1 snapshot of a running VM (ephemeral by default, optional Brotli compression).",
			vm_id_schema(json!({
				"name": { "type": "string" },
				"ephemeral": { "type": "boolean", "default": true },
				"compress": { "type": "boolean", "default": false }
			})),
		),
		tool(
			"vm_snapshot_restore",
			"Restore a VM from a previously saved snapshot name or path.",
			vm_id_schema(json!({
				"name": { "type": "string" },
				"path": { "type": "string" }
			})),
		),
		tool(
			"vm_snapshot_list",
			"List saved and ephemeral snapshots.",
			json!({
				"type": "object",
				"properties": {
					"vm_id": { "type": "string" }
				}
			}),
		),
		tool(
			"vm_snapshot_delete",
			"Delete a snapshot by name or path.",
			json!({
				"type": "object",
				"properties": {
					"vm_id": { "type": "string" },
					"name": { "type": "string" },
					"path": { "type": "string" }
				}
			}),
		),
		tool(
			"dbg_bugcheck_status",
			"Return any detected BSOD, halt loop, or Rust engine panic BugcheckReport for a VM.",
			vm_id_schema(json!({})),
		),
		tool(
			"dbg_regs",
			"Inspect the current guest CPU registers (ip, GPRs, segment registers).",
			vm_id_schema(json!({})),
		),
		tool(
			"dbg_mem_read",
			"Read physical guest RAM bytes (hex dump + ASCII) from a running VM.",
			vm_id_schema(json!({
				"addr": { "type": "string", "description": "Physical address (hex like 0x7c00 or decimal)." },
				"len": { "type": "integer", "description": "Byte count to read (default 256, max 4096)." }
			})),
		),
		tool(
			"dbg_mem_search",
			"Search live guest RAM for an ASCII string or hex byte sequence.",
			vm_id_schema(json!({
				"pattern": { "type": "string", "description": "ASCII text or space-separated hex bytes (e.g. '4D 5A 90')." },
				"is_hex": { "type": "boolean", "description": "Interpret pattern as hex bytes (default false)." },
				"max_hits": { "type": "integer", "description": "Maximum matches to return (default 16, max 128)." }
			})),
		),
		tool(
			"dbg_extract_file",
			"Extract a file (e.g. BOOTLOG.TXT, SYSTEM.INI) from a mounted FAT12/FAT16/FAT32 disk image.",
			vm_id_schema(json!({
				"path": { "type": "string", "description": "Guest path like C:\\BOOTLOG.TXT or BOOTLOG.TXT." },
				"drive": { "type": "integer", "description": "BIOS drive number (0=A:, 0x80=C:, optional)." }
			})),
		),
		tool(
			"dbg_trace_dll",
			"Return engine HLE/DLL trace statistics filtered by substring.",
			vm_id_schema(json!({
				"filter": { "type": "string", "description": "Optional module/export substring filter." },
				"schema_v1": { "type": "boolean", "description": "Emit Oracle Trace Schema v1 records (out_mem_deltas[] + cpu_post_hash) compatible with verify-port.mjs --diff-oracle (default false)." }
			})),
		),
		tool(
			"instance_spawn",
			"Compile an optional worktree and spawn an isolated agent-owned daemon instance on its own IPC socket.",
			json!({
				"type": "object",
				"properties": {
					"tree_path": { "type": "string" },
					"profile": { "type": "string", "enum": ["release", "debug"], "default": "release" },
					"target_dir": { "type": "string" }
				}
			}),
		),
		tool(
			"instance_hot_rebuild",
			"Build-first hot-rebuild of an isolated daemon instance with structured cargo diagnostics and live VM snapshot handoff.",
			json!({
				"type": "object",
				"properties": {
					"instance_id": { "type": "string" },
					"release": { "type": "boolean" }
				},
				"required": ["instance_id"]
			}),
		),
		tool(
			"instance_dispose",
			"Shut down an isolated daemon instance, unlink its socket, and clean staged binaries and snapshots.",
			json!({
				"type": "object",
				"properties": {
					"instance_id": { "type": "string" },
					"clean_snapshots": { "type": "boolean", "default": true }
				},
				"required": ["instance_id"]
			}),
		),
		tool(
			"instance_list",
			"List all managed agent-owned daemon instances.",
			json!({ "type": "object", "properties": {} }),
		),
		tool(
			"app_list",
			"List all bundled Win32 apps in vibeOS (parsed from src/dom/apps.ts) and their local staging status, extraFiles, env, and memory budgets.",
			json!({ "type": "object", "properties": {} }),
		),
		tool(
			"app_run",
			"Quick-launch and execute a real bundled Win32 app (e.g. roblox-studio, roblox-player, game-doom-win32) or explicit exe_path headless through X86HleKernel with max acceleration (eager JIT default). Returns exit code, stdout/stderr, loaded DLLs, windows, top API calls, and automatic headless PNG screenshot under ~/.cache/vibebox/snapshots/ephemeral/ (or inline base64).",
			json!({
				"type": "object",
				"properties": {
					"app_id": { "type": "string", "description": "Bundled app ID from app_list (e.g. roblox-studio, roblox-player, game-doom-win32)." },
					"exe_path": { "type": "string", "description": "Optional explicit local PE32/PE32+ executable path." },
					"cwd": { "type": "string", "description": "Guest working directory (default from app spec)." },
					"args": { "type": "array", "items": { "type": "string" } },
					"env": { "type": "object", "additionalProperties": { "type": "string" } },
					"jit_tiering": { "type": "string", "enum": ["eager", "aot-first", "background", "first-window", "interp-only"], "default": "eager" },
					"frames": { "type": "integer", "minimum": 1, "default": 60 },
					"max_insns_per_frame": { "type": "integer", "minimum": 1000, "default": 200000 },
					"max_wall_ms": { "type": "integer", "minimum": 50, "default": 1000 },
					"memory_mb": { "type": "integer", "minimum": 8 },
					"max_memory_mb": { "type": "integer", "minimum": 16 },
					"screenshot_path": { "type": "string" },
					"screenshot_format": { "type": "string", "enum": ["path", "base64", "none"], "default": "path" }
				}
			}),
		),
		tool(
			"app_verify_menu",
			"Audit Applications -> Games icons and bundled Win32 app extraFiles/env wiring locally against src/dom/apps.ts.",
			json!({ "type": "object", "properties": {} }),
		),
		tool(
			"app_smoke_test",
			"Run app_verify_menu plus app_run across specified app_ids (default: game-doom-win32, roblox-studio; pass 'all' for every staged app) as a pre-deploy gate.",
			json!({
				"type": "object",
				"properties": {
					"app_ids": {
						"description": "Array of app IDs or 'all'.",
						"oneOf": [
							{ "type": "array", "items": { "type": "string" } },
							{ "type": "string", "enum": ["all"] }
						]
					},
					"frames": { "type": "integer", "minimum": 1 }
				}
			}),
		),
	]
}

fn tool(name: &str, description: &str, input_schema: Value) -> Value {
	json!({
		"name": name,
		"description": description,
		"inputSchema": input_schema
	})
}

fn vm_id_schema(extra: Value) -> Value {
	let mut props = serde_json::Map::new();
	props.insert("vm_id".into(), json!({ "type": "string" }));
	if let Value::Object(map) = extra {
		for (k, v) in map {
			props.insert(k, v);
		}
	}
	json!({
		"type": "object",
		"properties": Value::Object(props),
		"required": ["vm_id"]
	})
}

#[cfg(test)]
mod tests {
	use super::*;
	use std::io::Cursor;

	#[test]
	fn mcp_initialize_ping_and_tools_list_roundtrip() {
		let input = concat!(
			"{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\",\"params\":{\"protocolVersion\":\"2024-11-05\"}}\n",
			"{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"}\n",
			"{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"ping\"}\n",
			"{\"jsonrpc\":\"2.0\",\"id\":3,\"method\":\"tools/list\"}\n"
		);
		let mut reader = Cursor::new(input.as_bytes());
		let mut out = Vec::new();
		let dummy_sock = PathBuf::from("/nonexistent/vibebox-test.sock");
		serve_stdio(&mut reader, &mut out, &dummy_sock).unwrap();

		let text = String::from_utf8(out).unwrap();
		let lines: Vec<Value> = text
			.lines()
			.map(|l| serde_json::from_str(l).unwrap())
			.collect();
		// Notification must not produce a response line -> exactly 3 responses.
		assert_eq!(lines.len(), 3);
		assert_eq!(lines[0]["id"], 1);
		assert_eq!(lines[0]["result"]["serverInfo"]["name"], "vibebox");
		assert_eq!(lines[1]["id"], 2);
		assert_eq!(lines[1]["result"], json!({}));
		assert_eq!(lines[2]["id"], 3);
		let tools = lines[2]["result"]["tools"].as_array().unwrap();
		assert!(tools.len() >= 25);
		assert!(tools.iter().any(|t| t["name"] == "vm_create"));
		assert!(tools.iter().any(|t| t["name"] == "vm_screenshot"));
		assert!(tools.iter().any(|t| t["name"] == "instance_hot_rebuild"));
		assert!(tools.iter().any(|t| t["name"] == "app_list"));
		assert!(tools.iter().any(|t| t["name"] == "app_run"));
		assert!(tools.iter().any(|t| t["name"] == "app_verify_menu"));
		assert!(tools.iter().any(|t| t["name"] == "app_smoke_test"));
	}

	#[test]
	fn format_tool_result_splits_app_run_base64_into_image_block() {
		let raw = json!({
			"ok": true,
			"app_id": "game-doom-win32",
			"base64": "iVBORw0KGgo="
		});
		let formatted = format_tool_result("app_run", raw);
		let content = formatted["content"].as_array().unwrap();
		assert_eq!(content.len(), 2);
		assert_eq!(content[0]["type"], "text");
		assert!(!content[0]["text"].as_str().unwrap().contains("iVBORw0KGgo="));
		assert_eq!(content[1]["type"], "image");
		assert_eq!(content[1]["mimeType"], "image/png");
		assert_eq!(content[1]["data"], "iVBORw0KGgo=");
	}

	#[test]
	fn format_tool_result_splits_screenshot_base64_into_image_block() {
		let raw = json!({
			"vm_id": "vm-1",
			"width": 640,
			"height": 400,
			"base64": "iVBORw0KGgo="
		});
		let formatted = format_tool_result("vm_screenshot", raw);
		let content = formatted["content"].as_array().unwrap();
		assert_eq!(content.len(), 2);
		assert_eq!(content[0]["type"], "text");
		assert!(!content[0]["text"].as_str().unwrap().contains("iVBORw0KGgo="));
		assert_eq!(content[1]["type"], "image");
		assert_eq!(content[1]["mimeType"], "image/png");
		assert_eq!(content[1]["data"], "iVBORw0KGgo=");
	}
}
