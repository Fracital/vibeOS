//! The native vibeOS root: $XDG_DATA_HOME/vibeos (~/.local/share/vibeos), seen as / by the native
//! vibeOS shell and its apps, and shared with the standalone vibebox so both resolve the same
//! files. It is the upper layer of an overlay: every write lands here; reads fall back to the
//! lower layer, the files vibeOS fetches from the network (public/ in a checkout, else the site),
//! cached under var/cache/vibeos-net. docs/VIBENATIVE_RUNTIME.md "Native root" has the rules.
//!
//! ```text
//! <root>/bin  usr/  etc/  var/  tmp/
//! <root>/home/<user>/.config  .local/share  .cache  Desktop  Documents  Downloads
//! <root>/home/<user>/.config/vibebox/            vibeBox settings and the VM list
//! <root>/home/<user>/vibeBox VMs/<VM name>/      one folder per VM
//! ```

#![allow(dead_code)]

use std::path::{Path, PathBuf};

/// The root (upper layer). VIBEOS_NATIVE_ROOT overrides it (tests, a second install).
pub fn root() -> PathBuf {
	if let Some(r) = std::env::var_os("VIBEOS_NATIVE_ROOT") {
		return PathBuf::from(r);
	}
	let data = std::env::var_os("XDG_DATA_HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join(".local/share"));
	data.join("vibeos")
}

/// The vibeOS user: $VIBEOS_USER, else the host login name, else "user".
pub fn user() -> String {
	let u = std::env::var("VIBEOS_USER").or_else(|_| std::env::var("USER")).unwrap_or_default();
	let clean: String = u.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-' || *c == '.').collect();
	if clean.is_empty() { "user".into() } else { clean }
}

pub fn home() -> PathBuf {
	root().join("home").join(user())
}

pub fn config_dir() -> PathBuf {
	home().join(".config")
}

pub fn vibebox_config_dir() -> PathBuf {
	config_dir().join("vibebox")
}

/// Folder of one vibeBox VM (its disks, saved states and settings).
pub fn vm_dir(name: &str) -> PathBuf {
	let safe: String = name.chars().map(|c| if c == '/' || c == '\0' { '_' } else { c }).collect();
	home().join("vibeBox VMs").join(safe)
}

/// The lower layer on disk: public/ of this checkout when there is one.
pub fn lower() -> Option<PathBuf> {
	let p = crate::repo_root().join("public");
	p.is_dir().then_some(p)
}

/// Where network files fetched for the lower layer are cached.
pub fn net_cache() -> PathBuf {
	root().join("var/cache/vibeos-net")
}

/// Creates the tree (idempotent): the FHS directories and the user's home with its XDG folders.
pub fn ensure() -> std::io::Result<PathBuf> {
	let r = root();
	for d in ["bin", "usr/bin", "usr/share", "etc", "var/cache", "var/lib", "tmp"] {
		std::fs::create_dir_all(r.join(d))?;
	}
	let h = home();
	for d in [".config/vibebox", ".local/share", ".cache", "Desktop", "Documents", "Downloads", "vibeBox VMs"] {
		std::fs::create_dir_all(h.join(d))?;
	}
	let passwd = r.join("etc/passwd");
	if !passwd.exists() {
		std::fs::write(&passwd, format!("root:x:0:0:root:/root:/bin/sh\n{u}:x:1000:1000:{u}:/home/{u}:/bin/sh\n", u = user()))?;
	}
	Ok(r)
}

/// Resolves a vibeOS absolute path for reading: the upper layer when the file exists there, else
/// the lower layer (checkout public/, then the network cache). None when neither has it.
pub fn resolve_read(vpath: &str) -> Option<PathBuf> {
	let rel = vpath.trim_start_matches('/');
	let up = root().join(rel);
	if up.exists() {
		return Some(up);
	}
	if let Some(l) = lower() {
		let p = l.join(rel);
		if p.exists() {
			return Some(p);
		}
	}
	let c = net_cache().join(rel);
	c.exists().then_some(c)
}

/// Resolves a vibeOS absolute path for writing: always the upper layer (parents created).
pub fn resolve_write(vpath: &str) -> std::io::Result<PathBuf> {
	let p = root().join(vpath.trim_start_matches('/'));
	if let Some(d) = p.parent() {
		std::fs::create_dir_all(d)?;
	}
	Ok(p)
}

/// The vibeOS path of a host path inside the root ("/home/vida/Desktop"), if it is one.
pub fn to_vpath(host: &Path) -> Option<String> {
	host.strip_prefix(root()).ok().map(|r| format!("/{}", r.display()))
}
