//! The HTTP/1.x proxy the guest reaches on 10.0.2.2:8080 (and through port 80 interception):
//! CONNECT becomes a Wisp TCP stream, other methods become a request the host fetches
//! (fetchForGuest in the TS, with its retro HTML downgrade), and the answer goes back as one
//! HTTP/1.1 response followed by FIN.

use super::text::{decode_latin1, js_parse_int, js_to_int32, js_trim, parse_request_line, split_set_cookie, url_hostname};
use super::*;

const MAX_PROXY_REQUEST_BYTES: usize = 2 * 1024 * 1024;

const HOP_BY_HOP_HEADERS: [&str; 13] = ["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade", "content-encoding", "content-length", "strict-transport-security", "content-security-policy", "content-security-policy-report-only"];

fn find_header_end(b: &[u8]) -> Option<usize> {
	b.windows(4).position(|w| w == b"\r\n\r\n").map(|i| i + 4)
}

fn landing_html(wisp_url: &str) -> String {
	[
		"<!DOCTYPE HTML PUBLIC \"-//W3C//DTD HTML 3.2 Final//EN\">",
		"<html><head><title>vibeDOS Wisp HTTP/HTTPS Gateway</title></head>",
		"<body bgcolor=\"#ffffff\" text=\"#111111\" link=\"#0000cc\" vlink=\"#551a8b\">",
		"<h1>vibeDOS Wisp HTTP/1.1 TLS-Offloading Proxy</h1>",
		&format!("<p>Gateway active at <b>10.0.2.2:8080</b> over Wisp relay <code>{}</code>.</p>", wisp_url),
		"<p>Configure your retro browser HTTP proxy to <b>10.0.2.2</b> port <b>8080</b>. Plain <code>http://</code> requests are automatically upgraded to modern TLS 1.3 HTTPS over Wisp and returned as clean HTTP/1.1 HTML.</p>",
		"<h2>Quick Test Links</h2>",
		"<ul>",
		"<li><a href=\"http://example.com/\">Example Domain (HTTPS via proxy)</a></li>",
		"<li><a href=\"http://frogfind.com/\">FrogFind Retro Search</a></li>",
		"<li><a href=\"http://68k.news/\">68k.news Headlines</a></li>",
		"<li><a href=\"http://theoldnet.com/\">The Old Net</a></li>",
		"</ul>",
		"<p>Mount the vibeOS Networking &amp; Browser Tools Disk (<b>D:</b>) and open <code>D:\\BROWSERS.HTM</code> for browser downloads and DOS/Win3.1 configs.</p>",
		"</body></html>",
	]
	.join("\r\n")
}

/// Record semantics: a repeated name overwrites the value in its first slot.
fn set_header(h: &mut Vec<(String, String)>, k: String, v: String) {
	match h.iter_mut().find(|e| e.0 == k) {
		Some(e) => e.1 = v,
		None => h.push((k, v)),
	}
}

impl WispNetworkStack {
	fn proxy_mut(&mut self, h: usize) -> &mut HttpProxyState {
		self.tcp(h).proxy.as_mut().unwrap()
	}

	pub(super) fn handle_http_proxy_payload(&mut self, nic: &mut dyn GuestNic, h: usize, data: &[u8]) {
		let Some(p) = self.tcp_ref(h).proxy.as_ref() else { return };
		if p.mode != ProxyMode::Reading {
			return;
		}
		if p.buffered_bytes + data.len() > MAX_PROXY_REQUEST_BYTES {
			self.send_http_proxy_error(nic, h, 413, "Payload Too Large", "Request exceeded 2 MiB proxy limit.");
			return;
		}
		let p = self.proxy_mut(h);
		p.chunks.push(data.to_vec());
		p.buffered_bytes += data.len();
		let combined = p.chunks.concat();
		if p.header_end < 0 {
			let Some(end) = find_header_end(&combined) else { return };
			p.header_end = end as i64;
			let text = decode_latin1(&combined[..end - 4]);
			let lines: Vec<&str> = text.split("\r\n").collect();
			let req_line = js_trim(lines.first().copied().unwrap_or(""));
			let Some((method, target)) = parse_request_line(req_line) else {
				self.send_http_proxy_error(nic, h, 400, "Bad Request", "Malformed HTTP proxy request line.");
				return;
			};
			let p = self.proxy_mut(h);
			p.method = method.to_ascii_uppercase();
			p.target = target;
			p.headers.clear();
			for line in &lines[1..] {
				if let Some(colon) = line.find(':') {
					if colon > 0 {
						let name = js_trim(&line[..colon]).to_lowercase();
						let val = js_trim(&line[colon + 1..]).to_string();
						set_header(&mut p.headers, name, val);
					}
				}
			}
			let cl = p.headers.iter().find(|e| e.0 == "content-length").map(|e| e.1.clone());
			p.content_length = match cl {
				Some(s) if !s.is_empty() => js_parse_int(&s).filter(|v| *v != 0.0).unwrap_or(0.0).max(0.0),
				_ => 0.0,
			};
		}
		let p = self.proxy_mut(h);
		let header_end = p.header_end as usize;

		// CONNECT host:port opens the tunnel as soon as the headers are in
		if p.method == "CONNECT" {
			let hp = js_trim(&p.target).to_string();
			let last = hp.rfind(':').filter(|&i| i > 0);
			let host = match last {
				Some(i) => hp[..i].to_string(),
				None => hp.clone(),
			};
			let port = match last {
				Some(i) => js_parse_int(&hp[i + 1..]).filter(|v| *v != 0.0).unwrap_or(443.0),
				None => 443.0,
			};
			if host.is_empty() {
				self.send_http_proxy_error(nic, h, 400, "Bad Request", "Missing target host for CONNECT.");
				return;
			}
			p.mode = ProxyMode::Tunnel;
			p.chunks.clear();
			p.buffered_bytes = 0;
			let sid = self.tcp_ref(h).stream_id;
			self.streams_by_id.set(sid, h);
			self.send_wisp_connect(nic, sid, WISP_STREAM_TCP, js_to_int32(port) as u16, &host);
			self.queue_tcp_to_guest(nic, h, b"HTTP/1.1 200 Connection Established\r\nProxy-Agent: vibeDOS-WispProxy/1.0\r\n\r\n");
			if combined.len() > header_end {
				self.send_wisp_data(nic, h, &combined[header_end..]);
			}
			return;
		}

		let available = combined.len() - header_end;
		if (available as f64) < p.content_length {
			return;
		}
		p.mode = ProxyMode::Fetching;
		let body = if p.content_length > 0.0 {
			let end = (header_end as f64 + p.content_length).min(combined.len() as f64) as usize;
			Some(combined[header_end..end].to_vec())
		} else {
			None
		};
		p.chunks.clear();
		p.buffered_bytes = 0;

		let mut url = p.target.clone();
		let lower = url.to_ascii_lowercase();
		if !(lower.starts_with("http://") || lower.starts_with("https://")) {
			// HTTP/1.0 browsers such as IE 2 send no Host header; intercepted connections still
			// know the name from the synthetic DNS address they were opened to
			let host = p.headers.iter().find(|e| e.0 == "host").map(|e| e.1.clone()).filter(|s| !s.is_empty()).or_else(|| p.intercept_host.clone().filter(|s| !s.is_empty())).unwrap_or_else(|| "10.0.2.2:8080".to_string());
			let path = if url.starts_with('/') { url.clone() } else { format!("/{}", url) };
			url = format!("http://{}{}", host, path);
		}

		// the built-in status page at http://10.0.2.2:8080/ or http://vibeos.local/
		match url_hostname(&url) {
			None => {
				self.send_http_proxy_error(nic, h, 400, "Bad Request", "Invalid target URL.");
				return;
			}
			Some(host) if matches!(host.as_str(), "10.0.2.2" | "vibeos.local" | "proxy.vibeos" | "proxy") => {
				let html = landing_html(&self.wisp_url());
				let resp = ProxyHttpResponse { status: 200, status_text: "OK".into(), headers: vec![("content-type".into(), "text/html; charset=iso-8859-1".into())], body: html.into_bytes() };
				self.send_http_proxy_response(nic, h, &resp);
				return;
			}
			_ => {}
		}
		let id = self.next_http_id;
		let p = self.proxy_mut(h);
		let req = ProxyHttpRequest { id, method: p.method.clone(), url, headers: p.headers.clone(), body };
		self.next_http_id += 1;
		self.tcp(h).pending_fetches += 1;
		self.http_pending.push((req.id, h));
		self.http_out.push(req);
	}

	/// The host's answer to request `id`: a response, or the fetch error message.
	pub fn complete_http(&mut self, nic: &mut dyn GuestNic, id: u64, result: Result<ProxyHttpResponse, String>, now: f64) {
		self.begin(now);
		if let Some(i) = self.http_pending.iter().position(|e| e.0 == id) {
			let (_, h) = self.http_pending.remove(i);
			self.tcp(h).pending_fetches -= 1;
			self.forget(h);
			if !self.closed && self.tcp_ref(h).state != TcpState::Closed {
				match result {
					Ok(resp) => self.send_http_proxy_response(nic, h, &resp),
					Err(msg) => self.send_http_proxy_error(nic, h, 502, "Bad Gateway", &format!("Wisp TLS proxy fetch failed: {}", msg)),
				}
			}
		}
		self.finish();
	}

	fn send_http_proxy_response(&mut self, nic: &mut dyn GuestNic, h: usize, resp: &ProxyHttpResponse) {
		if self.tcp_ref(h).state == TcpState::Closed {
			return;
		}
		let status = if resp.status == 0 { 200 } else { resp.status };
		let status_text = if resp.status_text.is_empty() { "OK" } else { &resp.status_text };
		let mut lines = vec![format!("HTTP/1.1 {} {}", status, status_text)];
		let mut has_type = false;
		for (raw, val) in &resp.headers {
			let key = raw.to_lowercase();
			if HOP_BY_HOP_HEADERS.contains(&key.as_str()) {
				continue;
			}
			if key == "content-type" {
				has_type = true;
			}
			let mut v = val.clone();
			// https and protocol-relative redirects become http so 16-bit browsers follow them through the proxy
			if key == "location" {
				if v.len() >= 8 && v.as_bytes()[..8].eq_ignore_ascii_case(b"https://") {
					v = format!("http://{}", &v[8..]);
				} else if v.starts_with("//") {
					v = format!("http:{v}");
				}
			}
			if key == "set-cookie" {
				for cookie in split_set_cookie(&v) {
					lines.push(format!("{}: {}", raw, cookie));
				}
				continue;
			}
			lines.push(format!("{}: {}", raw, v));
		}
		if !has_type {
			lines.push("Content-Type: application/octet-stream".into());
		}
		lines.push(format!("Content-Length: {}", resp.body.len()));
		lines.push("Connection: close".into());
		lines.push("X-VibeDOS-Proxy: Wisp-TLS-Offload".into());
		lines.push(String::new());
		lines.push(String::new());
		let mut full = lines.join("\r\n").into_bytes();
		full.extend_from_slice(&resp.body);
		if let Some(p) = self.tcp(h).proxy.as_mut() {
			p.mode = ProxyMode::Fetching;
		}
		self.queue_tcp_to_guest(nic, h, &full);
		self.close_tcp_to_guest(nic, h, false);
	}

	fn send_http_proxy_error(&mut self, nic: &mut dyn GuestNic, h: usize, status: u16, text: &str, detail: &str) {
		let html = format!("<html><head><title>{0} {1}</title></head><body><h1>{0} {1}</h1><p>{2}</p></body></html>", status, text, detail);
		let resp = ProxyHttpResponse { status, status_text: text.into(), headers: vec![("content-type".into(), "text/html; charset=iso-8859-1".into())], body: html.into_bytes() };
		self.send_http_proxy_response(nic, h, &resp);
	}
}
