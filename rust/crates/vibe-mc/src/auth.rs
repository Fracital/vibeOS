//! Login authentication: offline UUIDs, the RSA and AES-128-CFB8 handshake of online mode and the
//! session server check, plus the hybrid rule that only names owned by a Mojang account must
//! authenticate.

use aes::Aes128;
use aes::cipher::generic_array::GenericArray;
use aes::cipher::{BlockEncrypt, KeyInit};
use md5::{Digest as _, Md5};
use rsa::pkcs8::EncodePublicKey;
use rsa::{Pkcs1v15Encrypt, RsaPrivateKey, RsaPublicKey};
use sha1::Sha1;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AuthMode {
	/// every player joins with the name they chose and an offline UUID
	Offline,
	/// every player must hold a Mojang or Microsoft session
	Online,
	/// a name that belongs to a Mojang account must authenticate; any other name joins offline
	Hybrid,
}

impl AuthMode {
	pub fn parse(s: &str) -> Option<Self> {
		match s {
			"offline" => Some(AuthMode::Offline),
			"online" => Some(AuthMode::Online),
			"hybrid" => Some(AuthMode::Hybrid),
			_ => None,
		}
	}
}

/// UUID v3 of "OfflinePlayer:<name>", the same UUID a vanilla server in offline mode gives.
pub fn offline_uuid(name: &str) -> u128 {
	let mut h: [u8; 16] = Md5::digest(format!("OfflinePlayer:{name}").as_bytes()).into();
	h[6] = (h[6] & 0x0F) | 0x30;
	h[8] = (h[8] & 0x3F) | 0x80;
	u128::from_be_bytes(h)
}

/// The server hash of the session protocol: SHA-1 printed as a signed two's complement number
/// in hex, as Java's BigInteger.toString(16) does.
pub fn minecraft_digest(parts: &[&[u8]]) -> String {
	let mut sha = Sha1::new();
	for p in parts {
		sha.update(p);
	}
	let mut h: [u8; 20] = sha.finalize().into();
	let negative = h[0] & 0x80 != 0;
	if negative {
		let mut carry = true;
		for b in h.iter_mut().rev() {
			*b = !*b;
			if carry {
				let (v, c) = b.overflowing_add(1);
				*b = v;
				carry = c;
			}
		}
	}
	let hex: String = h.iter().map(|b| format!("{b:02x}")).collect();
	let trimmed = hex.trim_start_matches('0');
	let trimmed = if trimmed.is_empty() { "0" } else { trimmed };
	if negative { format!("-{trimmed}") } else { trimmed.to_string() }
}

/// AES-128 in 8-bit cipher feedback mode with the shared secret as key and IV, applied to the
/// whole stream in each direction once Encryption Response is accepted.
pub struct Cfb8 {
	cipher: Aes128,
	iv: [u8; 16],
}

impl Cfb8 {
	pub fn new(secret: &[u8; 16]) -> Self {
		Cfb8 { cipher: Aes128::new(GenericArray::from_slice(secret)), iv: *secret }
	}

	fn keystream(&self) -> u8 {
		let mut block = GenericArray::clone_from_slice(&self.iv);
		self.cipher.encrypt_block(&mut block);
		block[0]
	}

	fn shift(&mut self, c: u8) {
		self.iv.copy_within(1.., 0);
		self.iv[15] = c;
	}

	pub fn encrypt(&mut self, data: &mut [u8]) {
		for b in data {
			let c = *b ^ self.keystream();
			self.shift(c);
			*b = c;
		}
	}

	pub fn decrypt(&mut self, data: &mut [u8]) {
		for b in data {
			let c = *b;
			*b = c ^ self.keystream();
			self.shift(c);
		}
	}
}

/// The server's 1024-bit RSA key, made once at startup when any login can be online.
pub struct ServerKey {
	private: RsaPrivateKey,
	pub public_der: Vec<u8>,
}

impl ServerKey {
	pub fn generate() -> Self {
		let private = RsaPrivateKey::new(&mut rand::thread_rng(), 1024).expect("RSA key generation");
		let public_der = RsaPublicKey::from(&private).to_public_key_der().expect("public key DER").as_bytes().to_vec();
		ServerKey { private, public_der }
	}

	pub fn decrypt(&self, data: &[u8]) -> Option<Vec<u8>> {
		self.private.decrypt(Pkcs1v15Encrypt, data).ok()
	}
}

/// A verified profile from the session server.
pub struct Profile {
	pub uuid: u128,
	pub name: String,
	/// (name, value, signature) of each profile property, the skin textures among them
	pub properties: Vec<(String, String, Option<String>)>,
}

fn agent() -> ureq::Agent {
	ureq::Agent::config_builder()
		.http_status_as_error(false)
		.timeout_global(Some(std::time::Duration::from_secs(5)))
		.user_agent("vibe-mc")
		.build()
		.into()
}

fn url_escape(s: &str) -> String {
	s.bytes()
		.map(|b| match b {
			b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
			_ => format!("%{b:02X}"),
		})
		.collect()
}

/// Whether `name` belongs to a Mojang account. `None` when the profile service did not answer,
/// which hybrid mode treats as an offline name so a dead API never locks players out.
pub fn name_is_premium(name: &str) -> Option<bool> {
	let url = format!("https://api.mojang.com/users/profiles/minecraft/{}", url_escape(name));
	let resp = agent().get(&url).call().ok()?;
	match resp.status().as_u16() {
		200 => Some(true),
		204 | 404 => Some(false),
		_ => None,
	}
}

/// Asks the session server whether `name` joined with this server hash. Blocking: call it from
/// a blocking thread.
pub fn has_joined(name: &str, server_hash: &str) -> Result<Profile, String> {
	let url = format!(
		"https://sessionserver.mojang.com/session/minecraft/hasJoined?username={}&serverId={}",
		url_escape(name),
		url_escape(server_hash)
	);
	let mut resp = agent().get(&url).call().map_err(|e| format!("session server unreachable: {e}"))?;
	if resp.status().as_u16() != 200 {
		return Err(format!("session server answered {}", resp.status()));
	}
	let body = resp.body_mut().read_to_string().map_err(|e| format!("session server body: {e}"))?;
	let v: serde_json::Value = serde_json::from_str(&body).map_err(|e| format!("session server JSON: {e}"))?;
	let uuid = v["id"].as_str().and_then(crate::proto::parse_uuid).ok_or("session server sent no id")?;
	let name = v["name"].as_str().unwrap_or(name).to_string();
	let properties = v["properties"]
		.as_array()
		.map(|a| {
			a.iter()
				.filter_map(|p| Some((p["name"].as_str()?.to_string(), p["value"].as_str()?.to_string(), p["signature"].as_str().map(str::to_string))))
				.collect()
		})
		.unwrap_or_default();
	Ok(Profile { uuid, name, properties })
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn digest_matches_known_values() {
		// the three examples the protocol documentation gives for the server hash
		assert_eq!(minecraft_digest(&[b"Notch"]), "4ed1f46bbe04bc756bcb17c0c7ce3e4632f06a48");
		assert_eq!(minecraft_digest(&[b"jeb_"]), "-7c9d5b0044c130109a5d7b5fb5c317c02b4e28c1");
		assert_eq!(minecraft_digest(&[b"simon"]), "88e16a1019277b15d58faf0541e11910eb756f6");
	}

	#[test]
	fn offline_uuid_is_version_3() {
		let u = offline_uuid("Player");
		assert_eq!((u >> 76) & 0xF, 3);
		assert_eq!(crate::proto::uuid_string(u), "a01e3843-e521-3998-958a-f459800e4d11");
	}

	#[test]
	fn cfb8_round_trip() {
		let key = *b"0123456789abcdef";
		let mut enc = Cfb8::new(&key);
		let mut dec = Cfb8::new(&key);
		let msg = b"hello minecraft, split across calls".to_vec();
		let mut data = msg.clone();
		enc.encrypt(&mut data[..7]);
		enc.encrypt(&mut data[7..]);
		assert_ne!(data, msg);
		dec.decrypt(&mut data[..20]);
		dec.decrypt(&mut data[20..]);
		assert_eq!(data, msg);
	}
}
