//! Bearer token authentication and per-session leases.
//!
//! Two layers guard a session:
//!
//! 1. The bearer token. Every request except the health check needs
//!    `Authorization: Bearer <token>`. The comparison is constant time so a
//!    caller cannot learn the token by timing.
//! 2. The lease. A remote caller that owns a session holds the lease on it;
//!    every other caller gets 409 until the lease is released or expires.
//!    That keeps two agents from driving the same guest framebuffer at once.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// How long a lease lives without a renewal.
pub const DEFAULT_LEASE_TTL: Duration = Duration::from_secs(300);

/// One session's lease.
#[derive(Clone, Debug)]
pub struct Lease {
	pub owner: String,
	pub granted_at: Instant,
	pub expires_at: Instant,
}

impl Lease {
	pub fn is_expired(&self, now: Instant) -> bool {
		now >= self.expires_at
	}
}

/// The bearer token the service accepts.
#[derive(Clone)]
pub struct Auth {
	token: Vec<u8>,
}

impl Auth {
	/// Builds the auth from a token string.
	pub fn new(token: &str) -> Self {
		Self {
			token: token.as_bytes().to_vec(),
		}
	}

	/// Compares a presented token against the real one in constant time.
	pub fn check(&self, presented: Option<&str>) -> bool {
		let Some(presented) = presented else {
			return false;
		};
		let presented = presented.as_bytes();
		// Compare the lengths first but keep the byte loop over the real token,
		// so the work does not depend on how many bytes match.
		if presented.len() != self.token.len() {
			return false;
		}
		let mut diff = 0u8;
		for (a, b) in presented.iter().zip(self.token.iter()) {
			diff |= a ^ b;
		}
		diff == 0
	}
}

/// The lease table, one entry per session id.
#[derive(Default)]
pub struct Leases {
	inner: Mutex<HashMap<String, Lease>>,
}

impl Leases {
	pub fn new() -> Self {
		Self::default()
	}

	/// Grants the lease to `owner`.
	///
	/// Returns the lease that was replaced, so the caller can tell whether
	/// the session was already owned by somebody else.
	pub fn acquire(&self, session_id: &str, owner: &str, ttl: Duration) -> Result<Lease, Lease> {
		let mut map = self.inner.lock().unwrap_or_else(|e| e.into_inner());
		let now = Instant::now();
		if let Some(existing) = map.get(session_id)
			&& !existing.is_expired(now)
			&& existing.owner != owner
		{
			return Err(existing.clone());
		}
		let lease = Lease {
			owner: owner.to_string(),
			granted_at: now,
			expires_at: now + ttl,
		};
		map.insert(session_id.to_string(), lease.clone());
		Ok(lease)
	}

	/// Releases the lease, but only when `owner` holds it.
	pub fn release(&self, session_id: &str, owner: &str) -> bool {
		let mut map = self.inner.lock().unwrap_or_else(|e| e.into_inner());
		let now = Instant::now();
		match map.get(session_id) {
			Some(existing) if !existing.is_expired(now) && existing.owner == owner => {
				map.remove(session_id);
				true
			}
			_ => false,
		}
	}

	/// The current lease, if it is still live.
	pub fn get(&self, session_id: &str) -> Option<Lease> {
		let map = self.inner.lock().unwrap_or_else(|e| e.into_inner());
		let now = Instant::now();
		map.get(session_id)
			.filter(|l| !l.is_expired(now))
			.cloned()
	}

	/// The current lease holder, if the lease is still live.
	pub fn holder(&self, session_id: &str) -> Option<String> {
		self.get(session_id).map(|l| l.owner)
	}

	/// Checks that `owner` may drive the session.
	///
	/// A session with no live lease is free: the lease is about exclusivity,
	/// not about a second secret.
	pub fn may_drive(&self, session_id: &str, owner: &str) -> bool {
		match self.holder(session_id) {
			Some(holder) => holder == owner,
			None => true,
		}
	}

	/// Drops the lease of a session that is going away.
	pub fn forget(&self, session_id: &str) {
		let mut map = self.inner.lock().unwrap_or_else(|e| e.into_inner());
		map.remove(session_id);
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn token_comparison() {
		let auth = Auth::new("s3cret");
		assert!(auth.check(Some("s3cret")));
		assert!(!auth.check(Some("s3cre")));
		assert!(!auth.check(Some("s3cretx")));
		assert!(!auth.check(None));
	}

	#[test]
	fn lease_is_exclusive_until_released() {
		let leases = Leases::new();
		assert!(leases.acquire("s1", "alice", Duration::from_secs(60)).is_ok());
		assert!(leases.acquire("s1", "bob", Duration::from_secs(60)).is_err());
		assert!(leases.may_drive("s1", "alice"));
		assert!(!leases.may_drive("s1", "bob"));
		assert!(leases.release("s1", "alice"));
		assert!(leases.acquire("s1", "bob", Duration::from_secs(60)).is_ok());
	}

	#[test]
	fn expired_lease_frees_the_session() {
		let leases = Leases::new();
		assert!(leases.acquire("s1", "alice", Duration::from_millis(1)).is_ok());
		std::thread::sleep(Duration::from_millis(20));
		assert!(leases.acquire("s1", "bob", Duration::from_secs(60)).is_ok());
	}
}
