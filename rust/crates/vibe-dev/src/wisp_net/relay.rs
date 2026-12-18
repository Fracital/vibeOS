//! Relay endpoint selection of src/dom/relayEndpoints.ts: the public Wisp relays in order of
//! preference, the one in use now, and failover after a connection to one failed. The TS
//! module also probes every endpoint in the background; that is the host's job here (it calls
//! `select` with the probe winner), since this crate opens no sockets.

/// RELAY_ENDPOINTS in relayEndpoints.ts.
pub const RELAY_ENDPOINTS: [&str; 3] = [
	"wss://vibeos.fracit.al/wisp/",
	"wss://wisp.baby/",
	"wss://holywisp.fracit.al/",
];

/// A relay that is up opens its WebSocket in tens of milliseconds; waiting for the browser's
/// own connect timeout would stall the first connection.
pub const RELAY_PROBE_TIMEOUT_MS: f64 = 1500.0;

/// How long a failed endpoint is skipped by failover.
const FAILED_SKIP_MS: f64 = 60_000.0;

#[derive(Clone, Debug)]
pub struct RelaySelector {
	pub endpoints: Vec<String>,
	selected: String,
	failed_at: Vec<(String, f64)>,
}

impl Default for RelaySelector {
	fn default() -> Self {
		Self::new()
	}
}

impl RelaySelector {
	pub fn new() -> RelaySelector {
		let endpoints: Vec<String> = RELAY_ENDPOINTS.iter().map(|s| s.to_string()).collect();
		RelaySelector { selected: endpoints[0].clone(), endpoints, failed_at: Vec::new() }
	}

	pub fn is_known(&self, url: &str) -> bool {
		self.endpoints.iter().any(|e| e == url)
	}

	/// getRelayUrl(): the relay to use right now.
	pub fn url(&self) -> &str {
		&self.selected
	}

	/// The host's background probe picked `url`.
	pub fn select(&mut self, url: &str) {
		self.selected = url.to_string();
	}

	fn failed(&self, url: &str) -> Option<f64> {
		self.failed_at.iter().find(|(u, _)| u == url).map(|(_, t)| *t)
	}

	/// reportRelayFailure(url): switches to the next endpoint that has not failed in the last
	/// minute when `url` is the selected one; returns the selection.
	pub fn report_failure(&mut self, url: &str, now_ms: f64) -> String {
		match self.failed_at.iter_mut().find(|(u, _)| u == url) {
			Some(e) => e.1 = now_ms,
			None => self.failed_at.push((url.to_string(), now_ms)),
		}
		if url == self.selected {
			let next = self.endpoints.iter().find(|c| *c != url && self.failed(c).is_none_or(|at| now_ms - at > FAILED_SKIP_MS)).cloned();
			if let Some(n) = next {
				self.selected = n;
			}
		}
		self.selected.clone()
	}
}
