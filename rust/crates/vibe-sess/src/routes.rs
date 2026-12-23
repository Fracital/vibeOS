//! The HTTP routes of the session service.
//!
//! Every route lives here so the surface stays in one file and the other
//! modules stay about one thing each: the daemon client, the leases, the job
//! queue, the sessions.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{Value, json};

use crate::auth::{Auth, Leases, DEFAULT_LEASE_TTL};
use crate::daemon;
use crate::http::{Request, Response};
use crate::jobs::{JobQueue, OffloadMode, is_valid_env_id, job_json, query_capacity};
use crate::session::{SessionKind, SessionStore, encode_base64, fnv1a_64_hex};

/// The shared state every handler needs.
pub struct Service {
	pub auth: Auth,
	pub leases: Leases,
	pub sessions: Arc<SessionStore>,
	pub queue: Arc<JobQueue>,
	pub socket: PathBuf,
	pub started_at: std::time::Instant,
	pub version: String,
}

/// The owner a request acts as.
///
/// A caller may name the owner explicitly; otherwise the lease holder of the
/// session, otherwise the token itself.
fn owner_for(request: &Request, service: &Service, session_id: Option<&str>) -> String {
	if let Some(body) = body_json(request)
		&& let Some(owner) = body.get("owner").and_then(Value::as_str)
	{
		return owner.to_string();
	}
	if let Some(id) = session_id
		&& let Some(holder) = service.leases.holder(id)
	{
		return holder;
	}
	request
		.query
		.get("owner")
		.cloned()
		.unwrap_or_else(|| "anonymous".to_string())
}

/// Parses the request body as JSON, when it has one.
fn body_json(request: &Request) -> Option<Value> {
	if request.body.is_empty() {
		return None;
	}
	serde_json::from_slice::<Value>(&request.body).ok()
}

/// The tool arguments of a tool call, accepting either shape:
/// `{"arguments": {...}}` or the bare arguments object.
fn tool_arguments(request: &Request) -> Value {
	let Some(body) = body_json(request) else {
		return json!({});
	};
	if let Some(args) = body.get("arguments") {
		return args.clone();
	}
	if let Some(map) = body.as_object() {
		// A bare arguments object has no envelope key.
		if map.contains_key("arguments") {
			return body.get("arguments").cloned().unwrap_or_else(|| json!({}));
		}
		return body;
	}
	body
}

/// The routes.
pub fn handle(service: &Service, request: &Request) -> Response {
	// The health check is open, so an edge can probe the service without
	// holding the token.
	if request.path == "/v1/health" {
		return health(service);
	}

	if !service.auth.check(request.bearer()) {
		return Response::error(401, "missing or invalid bearer token");
	}

	let segments: Vec<&str> = request
		.path
		.split('/')
		.filter(|s| !s.is_empty())
		.collect();

	match segments.as_slice() {
		["v1", "capacity"] => match request.method.as_str() {
			"GET" => capacity(request),
			_ => Response::error(405, "use GET on /v1/capacity"),
		},
		["v1", "tools"] => match request.method.as_str() {
			"GET" => tools(service),
			_ => Response::error(405, "use GET on /v1/tools"),
		},
		["v1", "tools", name] => match request.method.as_str() {
			"POST" => call_tool(service, name, request),
			_ => Response::error(405, "use POST on /v1/tools/{name}"),
		},
		["v1", "sessions"] => match request.method.as_str() {
			"GET" => list_sessions(service),
			"POST" => create_session(service, request),
			_ => Response::error(405, "use GET or POST on /v1/sessions"),
		},
		["v1", "sessions", id] => match request.method.as_str() {
			"GET" => get_session(service, id),
			"DELETE" => delete_session(service, id, request),
			_ => Response::error(405, "use GET or DELETE on /v1/sessions/{id}"),
		},
		["v1", "sessions", id, "lease"] => match request.method.as_str() {
			"POST" => acquire_lease(service, id, request),
			"DELETE" => release_lease(service, id, request),
			_ => Response::error(405, "use POST or DELETE on /v1/sessions/{id}/lease"),
		},
		["v1", "sessions", id, "summary"] => match request.method.as_str() {
			"GET" => session_summary(service, id),
			_ => Response::error(405, "use GET on /v1/sessions/{id}/summary"),
		},
		["v1", "sessions", id, "screenshot"] | ["v1", "sessions", id, "screenshot.png"] => {
			match request.method.as_str() {
				"GET" => screenshot(service, id, request),
				_ => Response::error(405, "use GET on /v1/sessions/{id}/screenshot"),
			}
		}
		["v1", "sessions", id, "input"] => match request.method.as_str() {
			"POST" => desktop_input(service, id, request),
			_ => Response::error(405, "use POST on /v1/sessions/{id}/input"),
		},
		["v1", "sessions", id, "batch"] => match request.method.as_str() {
			"POST" => session_batch(service, id, request),
			_ => Response::error(405, "use POST on /v1/sessions/{id}/batch"),
		},
		["v1", "jobs"] => match request.method.as_str() {
			"GET" => list_jobs(service),
			"POST" => create_job(service, request),
			_ => Response::error(405, "use GET or POST on /v1/jobs"),
		},
		["v1", "jobs", id] => match request.method.as_str() {
			"GET" => get_job(service, id),
			_ => Response::error(405, "use GET on /v1/jobs/{id}"),
		},
		["v1", "jobs", id, "log"] => match request.method.as_str() {
			"GET" => job_log(service, id, request),
			_ => Response::error(405, "use GET on /v1/jobs/{id}/log"),
		},
		["v1", "jobs", id, "cancel"] => match request.method.as_str() {
			"POST" => cancel_job(service, id, request),
			_ => Response::error(405, "use POST on /v1/jobs/{id}/cancel"),
		},
		_ => Response::error(404, "no such route"),
	}
}

/// The health check.
fn health(service: &Service) -> Response {
	let daemon_up = match service.sessions.call("ping", json!({})) {
		Ok(v) => v.get("pong").and_then(Value::as_bool).unwrap_or(false),
		Err(e) => {
			return Response::json(
				503,
				&json!({
					"status": "degraded",
					"daemon": { "ok": false, "error": e },
					"version": service.version,
				}),
			);
		}
	};
	Response::json(
		200,
		&json!({
			"status": "ok",
			"version": service.version,
			"uptime_secs": service.started_at.elapsed().as_secs(),
			"daemon": { "ok": daemon_up, "socket": service.socket.display().to_string() },
			"sessions": service.sessions.list().len(),
			"jobs": service.queue.list().len(),
		}),
	)
}

/// The tool catalogue, read live from the real vibebox MCP bridge.
fn tools(service: &Service) -> Response {
	let Some(bin) = daemon::find_vibebox_bin() else {
		return Response::json(
			503,
			&json!({
				"error": {
					"status": 503,
					"message": "vibebox binary not found: set VIBEBOX_BIN or put vibebox on PATH",
				}
			}),
		);
	};
	match daemon::tool_catalogue(&bin, &service.socket) {
		Ok(list) => {
			// Every tool with its JSON Schema, the shape a caller binds to,
			// and the route that invokes it, so a caller never has to guess
			// where a tool lives.
			let items: Vec<Value> = list
				.iter()
				.map(|t| {
					let name = t.get("name").and_then(Value::as_str).unwrap_or_default();
					json!({
						"name": name,
						"description": t.get("description").and_then(Value::as_str).unwrap_or_default(),
						"inputSchema": t.get("inputSchema").cloned().unwrap_or_else(|| json!({"type": "object"})),
						"method": "POST",
						"path": format!("/v1/tools/{name}"),
					})
				})
				.collect();
			Response::json(
				200,
				&json!({
					"tools": items,
					"count": items.len(),
					"source": format!("{} mcp tools/list", bin.display()),
				}),
			)
		}
		Err(e) => Response::json(
			503,
			&json!({ "error": { "status": 503, "message": e } }),
		),
	}
}

/// The four app tools the MCP bridge runs through `tooling/mcp-app-runner.mjs`
/// rather than the daemon (rust/crates/vibe-box/src/mcp.rs:200).
fn is_app_tool(name: &str) -> bool {
	matches!(
		name,
		"app_list" | "app_run" | "app_verify_menu" | "app_smoke_test"
	)
}

/// Forwards one tool call to the daemon, or to the MCP bridge for the app
/// tools.
fn call_tool(service: &Service, name: &str, request: &Request) -> Response {
	let args = tool_arguments(request);
	if is_app_tool(name) {
		let Some(bin) = daemon::find_vibebox_bin() else {
			return Response::json(
				503,
				&json!({
					"error": {
						"status": 503,
						"message": "vibebox binary not found: set VIBEBOX_BIN or put vibebox on PATH",
					}
				}),
			);
		};
		return match daemon::call_tool_via_mcp(&bin, &service.socket, name, &args) {
			Ok(result) => Response::json(200, &json!({ "tool": name, "result": result })),
			Err(e) => Response::json(
				400,
				&json!({ "error": { "status": 400, "message": e, "tool": name } }),
			),
		};
	}
	match service.sessions.call(name, args) {
		Ok(result) => Response::json(200, &json!({ "tool": name, "result": result })),
		Err(e) => Response::json(
			400,
			&json!({ "error": { "status": 400, "message": e, "tool": name } }),
		),
	}
}

/// Lists the sessions.
fn list_sessions(service: &Service) -> Response {
	let sessions: Vec<Value> = service.sessions.list().iter().map(|s| s.to_json()).collect();
	Response::json(
		200,
		&json!({ "sessions": sessions, "count": sessions.len() }),
	)
}

/// Creates a session.
fn create_session(service: &Service, request: &Request) -> Response {
	let body = body_json(request).unwrap_or_else(|| json!({}));
	let kind = body
		.get("kind")
		.and_then(Value::as_str)
		.unwrap_or("vm");
	let label = body
		.get("label")
		.and_then(Value::as_str)
		.map(|s| s.to_string());
	let owner = owner_for(request, service, None);

	let result = match SessionKind::parse(kind) {
		Some(SessionKind::Vm) => {
			let Some(preset) = body.get("preset").and_then(Value::as_str) else {
				return Response::error(400, "a vm session needs a 'preset' (or 'snapshot')");
			};
			service.sessions.create_vm(preset, &owner, label)
		}
		Some(SessionKind::Desktop) => {
			let width = body.get("width").and_then(Value::as_u64).unwrap_or(1280) as u32;
			let height = body.get("height").and_then(Value::as_u64).unwrap_or(800) as u32;
			service.sessions.create_desktop(width, height, &owner, label)
		}
		None => {
			return Response::error(
				400,
				&format!("unknown session kind '{kind}': use 'vm' or 'desktop'"),
			);
		}
	};

	match result {
		Ok(session) => Response::json(201, &session.to_json()),
		Err(e) => Response::json(
			500,
			&json!({ "error": { "status": 500, "message": e } }),
		),
	}
}

/// One session.
fn get_session(service: &Service, id: &str) -> Response {
	match service.sessions.get(id) {
		Some(session) => Response::json(200, &session.to_json()),
		None => Response::error(404, &format!("session '{id}' not found")),
	}
}

/// Destroys a session.
fn delete_session(service: &Service, id: &str, request: &Request) -> Response {
	let owner = owner_for(request, service, Some(id));
	if !service.leases.may_drive(id, &owner) {
		return Response::error(409, &format!("session '{id}' is leased by somebody else"));
	}
	match service.sessions.destroy(id) {
		Ok(()) => {
			service.leases.forget(id);
			Response::json(200, &json!({ "session_id": id, "destroyed": true }))
		}
		Err(e) => Response::json(
			404,
			&json!({ "error": { "status": 404, "message": e } }),
		),
	}
}

/// Grants the lease on a session.
fn acquire_lease(service: &Service, id: &str, request: &Request) -> Response {
	let Some(_session) = service.sessions.get(id) else {
		return Response::error(404, &format!("session '{id}' not found"));
	};
	let body = body_json(request).unwrap_or_else(|| json!({}));
	let owner = body
		.get("owner")
		.and_then(Value::as_str)
		.map(|s| s.to_string())
		.unwrap_or_else(|| owner_for(request, service, Some(id)));
	let ttl = body
		.get("ttl_secs")
		.and_then(Value::as_u64)
		.map(Duration::from_secs)
		.unwrap_or(DEFAULT_LEASE_TTL);

	match service.leases.acquire(id, &owner, ttl) {
		Ok(lease) => Response::json(
			200,
			&json!({
				"session_id": id,
				"owner": lease.owner,
				"ttl_secs": ttl.as_secs(),
				"expires_in_secs": lease.expires_at.saturating_duration_since(std::time::Instant::now()).as_secs(),
			}),
		),
		Err(existing) => Response::json(
			409,
			&json!({
				"error": {
					"status": 409,
					"message": format!("session '{id}' is leased by '{}'", existing.owner),
				},
				"lease": { "owner": existing.owner },
			}),
		),
	}
}

/// Releases the lease on a session.
fn release_lease(service: &Service, id: &str, request: &Request) -> Response {
	let body = body_json(request).unwrap_or_else(|| json!({}));
	let owner = body
		.get("owner")
		.and_then(Value::as_str)
		.map(|s| s.to_string())
		.unwrap_or_else(|| owner_for(request, service, Some(id)));
	if service.leases.release(id, &owner) {
		Response::json(200, &json!({ "session_id": id, "released": true, "owner": owner }))
	} else {
		Response::json(
			409,
			&json!({
				"error": {
					"status": 409,
					"message": format!("session '{id}' is not leased by '{owner}'"),
				}
			}),
		)
	}
}

/// The input a caller sends to a desktop session.
///
/// One body shape, so a caller does not have to know which kind of input it
/// is sending: `{"action":"key","value":"ctrl+t"}`, `{"action":"type",
/// "value":"hello"}`, `{"action":"click","x":300,"y":250,"button":1}` or
/// `{"action":"move","x":300,"y":250}`.
fn desktop_input(service: &Service, id: &str, request: &Request) -> Response {
	let Some(session) = service.sessions.get(id) else {
		return Response::error(404, &format!("session '{id}' not found"));
	};
	if session.kind != SessionKind::Desktop {
		return Response::error(
			400,
			&format!(
				"session '{id}' is a {} session: drive it with the vm_* tools, not /input",
				session.kind.as_str()
			),
		);
	}
	let owner = owner_for(request, service, Some(id));
	if !service.leases.may_drive(id, &owner) {
		return Response::error(409, &format!("session '{id}' is leased by somebody else"));
	}
	let body = body_json(request).unwrap_or_else(|| json!({}));
	let action = body
		.get("action")
		.and_then(Value::as_str)
		.unwrap_or_default()
		.to_string();

	let result = match action.as_str() {
		"key" => {
			let Some(value) = body.get("value").and_then(Value::as_str) else {
				return Response::error(400, "a key action needs a 'value', for example 'ctrl+t'");
			};
			service.sessions.desktop_key(id, value)
		}
		"type" => {
			let Some(value) = body.get("value").and_then(Value::as_str) else {
				return Response::error(400, "a type action needs a 'value'");
			};
			service.sessions.desktop_type_text(id, value)
		}
		"click" => {
			let x = body.get("x").and_then(Value::as_u64).unwrap_or(0) as u32;
			let y = body.get("y").and_then(Value::as_u64).unwrap_or(0) as u32;
			let button = body.get("button").and_then(Value::as_u64).unwrap_or(1) as u8;
			service.sessions.desktop_click(id, x, y, button)
		}
		"move" => {
			let x = body.get("x").and_then(Value::as_u64).unwrap_or(0) as u32;
			let y = body.get("y").and_then(Value::as_u64).unwrap_or(0) as u32;
			service.sessions.desktop_move(id, x, y)
		}
		"wheel" => {
			let delta = body
				.get("delta")
				.or_else(|| body.get("up"))
				.and_then(Value::as_i64)
				.unwrap_or(1) as i32;
			service.sessions.desktop_wheel(id, delta)
		}
		other => {
			return Response::error(
				400,
				&format!("unknown action '{other}': use key, type, click, move or wheel"),
			);
		}
	};

	match result {
		Ok(()) => Response::json(200, &json!({ "session_id": id, "action": action, "ok": true })),
		Err(e) => Response::json(
			500,
			&json!({ "error": { "status": 500, "message": e } }),
		),
	}
}

/// Compact summary of one session: identity, lease, frame hash, dimensions,
/// and active job count.
fn session_summary(service: &Service, id: &str) -> Response {
	let Some(session) = service.sessions.get(id) else {
		return Response::error(404, &format!("session '{id}' not found"));
	};
	let lease = service.leases.get(id).map(|l| {
		json!({
			"owner": l.owner,
			"expires_in_secs": l
				.expires_at
				.saturating_duration_since(std::time::Instant::now())
				.as_secs(),
		})
	});
	Response::json(
		200,
		&json!({
			"id": session.id,
			"kind": session.kind.as_str(),
			"preset": session.preset,
			"label": session.label,
			"status": "running",
			"lease": lease,
			"frame_hash": session.last_frame_hash,
			"dimensions": {
				"width": session.width,
				"height": session.height,
			},
			"active_jobs": service.queue.active_count(),
			"age_secs": session.created_at.elapsed().as_secs(),
		}),
	)
}

/// Checks whether an `If-None-Match` header value matches a frame hash.
fn etag_matches(if_none_match: &str, raw_hash: &str) -> bool {
	for candidate in if_none_match.split(',') {
		let token = candidate.trim();
		if token == "*" {
			return true;
		}
		let token = token.strip_prefix("W/").unwrap_or(token).trim();
		let unquoted = token
			.strip_prefix('"')
			.and_then(|s| s.strip_suffix('"'))
			.unwrap_or(token);
		if unquoted == raw_hash {
			return true;
		}
	}
	false
}

/// The PNG frame of a session, with strong ETag caching and 304 support.
fn screenshot(service: &Service, id: &str, request: &Request) -> Response {
	let Some(session) = service.sessions.get(id) else {
		return Response::error(404, &format!("session '{id}' not found"));
	};
	let owner = owner_for(request, service, Some(id));
	if !service.leases.may_drive(id, &owner) {
		return Response::error(409, &format!("session '{id}' is leased by somebody else"));
	}
	match service.sessions.screenshot(&session) {
		Ok(png) => {
			let hash = fnv1a_64_hex(&png);
			let etag = format!("\"{hash}\"");
			if let Some(inm) = request.headers.get("if-none-match")
				&& etag_matches(inm, &hash)
			{
				return Response::not_modified(&etag).with_header("Cache-Control", "no-cache");
			}
			Response::bytes(200, "image/png", png)
				.with_header("ETag", &etag)
				.with_header("Cache-Control", "no-cache")
		}
		Err(e) => Response::json(
			500,
			&json!({ "error": { "status": 500, "message": e } }),
		),
	}
}

/// Maximum number of steps allowed in one `/batch` request.
const MAX_BATCH_STEPS: usize = 64;

/// Maximum duration of a single `wait` step, in milliseconds.
const MAX_WAIT_MS: u64 = 30_000;

/// One validated step inside a `/v1/sessions/{id}/batch` request.
#[derive(Debug, PartialEq, Eq)]
enum BatchStep {
	Click { x: u32, y: u32, button: u8 },
	Move { x: u32, y: u32 },
	Type { value: String },
	Key { value: String },
	Wheel { delta: i32 },
	Wait { ms: u64 },
}

fn parse_button(value: Option<&Value>) -> Result<u8, String> {
	match value {
		None => Ok(1),
		Some(v) if v.is_u64() => {
			let n = v.as_u64().unwrap_or(1);
			if (1..=3).contains(&n) {
				Ok(n as u8)
			} else {
				Err(format!("invalid mouse button {n}: use 1, 2 or 3"))
			}
		}
		Some(v) if v.is_string() => match v.as_str().unwrap_or_default() {
			"left" => Ok(1),
			"middle" => Ok(2),
			"right" => Ok(3),
			other => Err(format!("invalid mouse button '{other}': use left, middle or right")),
		},
		Some(_) => Err("mouse button must be 1..3 or left/middle/right".to_string()),
	}
}

fn button_name(button: u8) -> &'static str {
	match button {
		2 => "middle",
		3 => "right",
		_ => "left",
	}
}

fn parse_batch_steps(body: &Value) -> Result<Vec<BatchStep>, String> {
	let Some(items) = body.get("steps").and_then(Value::as_array) else {
		return Err("batch request needs a 'steps' array".to_string());
	};
	if items.len() > MAX_BATCH_STEPS {
		return Err(format!(
			"too many batch steps ({}): maximum is {MAX_BATCH_STEPS}",
			items.len()
		));
	}
	let mut steps = Vec::with_capacity(items.len());
	for (idx, item) in items.iter().enumerate() {
		let action = item
			.get("action")
			.and_then(Value::as_str)
			.unwrap_or_default();
		let step = match action {
			"click" => {
				let x = item.get("x").and_then(Value::as_u64).unwrap_or(0) as u32;
				let y = item.get("y").and_then(Value::as_u64).unwrap_or(0) as u32;
				let button = parse_button(item.get("button"))
					.map_err(|e| format!("step {idx}: {e}"))?;
				BatchStep::Click { x, y, button }
			}
			"move" => {
				let x = item.get("x").and_then(Value::as_u64).unwrap_or(0) as u32;
				let y = item.get("y").and_then(Value::as_u64).unwrap_or(0) as u32;
				BatchStep::Move { x, y }
			}
			"type" => {
				let Some(value) = item
					.get("value")
					.or_else(|| item.get("text"))
					.and_then(Value::as_str)
				else {
					return Err(format!("step {idx}: type action needs 'value' (or 'text')"));
				};
				BatchStep::Type {
					value: value.to_string(),
				}
			}
			"key" => {
				let Some(value) = item
					.get("value")
					.or_else(|| item.get("chord"))
					.and_then(Value::as_str)
				else {
					return Err(format!("step {idx}: key action needs 'value' (or 'chord')"));
				};
				BatchStep::Key {
					value: value.to_string(),
				}
			}
			"wheel" => {
				let delta = item
					.get("delta")
					.or_else(|| item.get("up"))
					.or_else(|| item.get("notches"))
					.and_then(Value::as_i64)
					.unwrap_or(1) as i32;
				BatchStep::Wheel { delta }
			}
			"wait" => {
				let ms = item
					.get("ms")
					.or_else(|| item.get("duration_ms"))
					.and_then(Value::as_u64)
					.unwrap_or(100)
					.min(MAX_WAIT_MS);
				BatchStep::Wait { ms }
			}
			other => {
				return Err(format!(
					"step {idx}: unknown action '{other}': use click, move, type, key, wheel or wait"
				));
			}
		};
		steps.push(step);
	}
	Ok(steps)
}

/// Runs a sequence of input steps in one HTTP round-trip and optionally returns
/// the resulting screenshot and frame hash.
fn session_batch(service: &Service, id: &str, request: &Request) -> Response {
	let Some(session) = service.sessions.get(id) else {
		return Response::error(404, &format!("session '{id}' not found"));
	};
	let owner = owner_for(request, service, Some(id));
	if !service.leases.may_drive(id, &owner) {
		return Response::error(409, &format!("session '{id}' is leased by somebody else"));
	}
	let body = body_json(request).unwrap_or_else(|| json!({}));
	let steps = match parse_batch_steps(&body) {
		Ok(s) => s,
		Err(e) => return Response::error(400, &e),
	};
	let return_screenshot = body
		.get("return_screenshot")
		.and_then(Value::as_bool)
		.unwrap_or(false);

	for (idx, step) in steps.iter().enumerate() {
		let res = match step {
			BatchStep::Wait { ms } => {
				if *ms > 0 {
					std::thread::sleep(Duration::from_millis(*ms));
				}
				Ok(())
			}
			BatchStep::Click { x, y, button } => match session.kind {
				SessionKind::Desktop => service.sessions.desktop_click(id, *x, *y, *button),
				SessionKind::Vm => service
					.sessions
					.vm_click(&session, *x, *y, button_name(*button)),
			},
			BatchStep::Move { x, y } => match session.kind {
				SessionKind::Desktop => service.sessions.desktop_move(id, *x, *y),
				SessionKind::Vm => service.sessions.vm_move(&session, *x, *y),
			},
			BatchStep::Type { value } => match session.kind {
				SessionKind::Desktop => service.sessions.desktop_type_text(id, value),
				SessionKind::Vm => service.sessions.vm_type_text(&session, value),
			},
			BatchStep::Key { value } => match session.kind {
				SessionKind::Desktop => service.sessions.desktop_key(id, value),
				SessionKind::Vm => service.sessions.vm_key(&session, value),
			},
			BatchStep::Wheel { delta } => match session.kind {
				SessionKind::Desktop => service.sessions.desktop_wheel(id, *delta),
				SessionKind::Vm => service.sessions.vm_wheel(&session, *delta),
			},
		};
		if let Err(e) = res {
			return Response::json(
				500,
				&json!({
					"error": {
						"status": 500,
						"message": format!("batch step {idx} failed: {e}"),
					},
					"steps_executed": idx,
				}),
			);
		}
	}

	if return_screenshot {
		match service.sessions.screenshot(&session) {
			Ok(png) => {
				let hash = fnv1a_64_hex(&png);
				let b64 = encode_base64(&png);
				Response::json(
					200,
					&json!({
						"session_id": id,
						"ok": true,
						"steps_executed": steps.len(),
						"frame_hash": hash,
						"screenshot_base64": b64,
					}),
				)
			}
			Err(e) => Response::json(
				500,
				&json!({
					"error": {
						"status": 500,
						"message": format!("batch screenshot failed: {e}"),
					},
					"steps_executed": steps.len(),
				}),
			),
		}
	} else {
		Response::json(
			200,
			&json!({
				"session_id": id,
				"ok": true,
				"steps_executed": steps.len(),
			}),
		)
	}
}

/// Reports host/bench capacity from `holywisp env capacity`.
fn capacity(request: &Request) -> Response {
	let kind = request
		.query
		.get("kind")
		.map(String::as_str)
		.unwrap_or("compile");
	if !is_valid_env_id(kind) {
		return Response::error(400, &format!("invalid capacity kind '{kind}'"));
	}
	match query_capacity(kind) {
		Ok(val) => Response::json(200, &val),
		Err(e) => Response::error(503, &e),
	}
}

/// Lists the jobs.
fn list_jobs(service: &Service) -> Response {
	let jobs: Vec<Value> = service.queue.list().iter().map(job_json).collect();
	Response::json(200, &json!({ "jobs": jobs, "count": jobs.len() }))
}

/// Queues a job, optionally scoped to a holywisp env and offload mode.
fn create_job(service: &Service, request: &Request) -> Response {
	let body = body_json(request).unwrap_or_else(|| json!({}));
	let Some(command) = body.get("command").and_then(Value::as_str) else {
		return Response::error(400, "a job needs a 'command'");
	};
	let cwd = body
		.get("cwd")
		.and_then(Value::as_str)
		.map(PathBuf::from)
		.unwrap_or_else(crate::session::repo_root);
	let env_id = match body.get("env_id") {
		None | Some(Value::Null) => None,
		Some(Value::String(s)) => {
			if !is_valid_env_id(s) {
				return Response::error(
					400,
					&format!("invalid env_id '{s}': must match ^[a-zA-Z0-9._-]+$"),
				);
			}
			Some(s.clone())
		}
		Some(_) => return Response::error(400, "'env_id' must be a string"),
	};
	let offload = match body.get("offload") {
		None | Some(Value::Null) => OffloadMode::Local,
		Some(Value::String(s)) => match OffloadMode::parse(s) {
			Some(m) => m,
			None => {
				return Response::error(
					400,
					&format!("invalid offload '{s}': use 'auto' or 'local'"),
				);
			}
		},
		Some(_) => return Response::error(400, "'offload' must be 'auto' or 'local'"),
	};
	let owner = owner_for(request, service, None);
	match service
		.queue
		.enqueue_with_options(command, &cwd, &owner, env_id, offload)
	{
		Ok(job) => Response::json(201, &job_json(&job)),
		Err(e) => Response::json(
			400,
			&json!({ "error": { "status": 400, "message": e } }),
		),
	}
}

/// One job.
fn get_job(service: &Service, id: &str) -> Response {
	match service.queue.get(id) {
		Some(job) => Response::json(200, &job_json(&job)),
		None => Response::error(404, &format!("job '{id}' not found")),
	}
}

/// The log of a job, as text.
fn job_log(service: &Service, id: &str, request: &Request) -> Response {
	let Some(job) = service.queue.get(id) else {
		return Response::error(404, &format!("job '{id}' not found"));
	};
	let owner = owner_for(request, service, None);
	if !job.owner.is_empty() && job.owner != owner && job.owner != "anonymous" {
		return Response::error(403, "the job belongs to somebody else");
	}
	let text = std::fs::read_to_string(&job.log_path).unwrap_or_default();
	Response::bytes(200, "text/plain; charset=utf-8", text.into_bytes())
}

/// Cancels a job.
fn cancel_job(service: &Service, id: &str, request: &Request) -> Response {
	let Some(job) = service.queue.get(id) else {
		return Response::error(404, &format!("job '{id}' not found"));
	};
	let owner = owner_for(request, service, None);
	if !job.owner.is_empty() && job.owner != owner && job.owner != "anonymous" {
		return Response::error(403, "the job belongs to somebody else");
	}
	if service.queue.cancel(id) {
		Response::json(200, &json!({ "job_id": id, "cancelled": true }))
	} else {
		Response::json(
			409,
			&json!({
				"error": {
					"status": 409,
					"message": format!("job '{id}' is not running"),
				}
			}),
		)
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn etag_matching_handles_quoted_weak_lists_and_star() {
		let hash = "85944171f73967e8";
		assert!(etag_matches("\"85944171f73967e8\"", hash));
		assert!(etag_matches("W/\"85944171f73967e8\"", hash));
		assert!(etag_matches("85944171f73967e8", hash));
		assert!(etag_matches("\"other\", \"85944171f73967e8\"", hash));
		assert!(etag_matches("*", hash));
		assert!(!etag_matches("\"0000000000000000\"", hash));
	}

	#[test]
	fn batch_parser_validates_all_actions() {
		let body = json!({
			"steps": [
				{ "action": "click", "x": 10, "y": 20, "button": "right" },
				{ "action": "move", "x": 30, "y": 40 },
				{ "action": "type", "value": "dir" },
				{ "action": "key", "value": "Return" },
				{ "action": "wheel", "delta": -2 },
				{ "action": "wait", "ms": 50 }
			]
		});
		let steps = parse_batch_steps(&body).unwrap();
		assert_eq!(
			steps,
			vec![
				BatchStep::Click { x: 10, y: 20, button: 3 },
				BatchStep::Move { x: 30, y: 40 },
				BatchStep::Type { value: "dir".to_string() },
				BatchStep::Key { value: "Return".to_string() },
				BatchStep::Wheel { delta: -2 },
				BatchStep::Wait { ms: 50 },
			]
		);
	}

	#[test]
	fn batch_parser_rejects_bad_action_and_missing_value() {
		assert!(parse_batch_steps(&json!({})).is_err());
		assert!(parse_batch_steps(&json!({ "steps": [{ "action": "bogus" }] })).is_err());
		assert!(parse_batch_steps(&json!({ "steps": [{ "action": "type" }] })).is_err());
		assert!(parse_batch_steps(&json!({ "steps": [{ "action": "key" }] })).is_err());
		assert!(
			parse_batch_steps(&json!({ "steps": [{ "action": "click", "button": 9 }] })).is_err()
		);
	}
}
