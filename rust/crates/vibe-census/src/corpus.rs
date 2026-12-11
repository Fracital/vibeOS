//! The census corpus written by tooling/census/build-corpus.mjs:
//! `blobs/<aa>/<sha256>.zst` holds each distinct file once, and `manifest.jsonl` lists every
//! (blob, source, path) pair, so one blob can stand for the same DLL on several disks.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

#[derive(Clone, Debug)]
pub struct Origin {
	pub source: String,
	pub os: String,
	pub path: String,
	/// Catalog package the file ships in ("apps:winzip", "programs:notepad", "games:doom");
	/// empty for disk images, whose files are the OS itself.
	pub package: String,
}

#[derive(Clone, Debug)]
pub struct Blob {
	pub sha256: String,
	pub origins: Vec<Origin>,
}

impl Blob {
	/// Catalog programs are what the Win32 HLE runs: the game, program and app packs.
	/// Disk images are system files, run by the full-machine CPUs.
	pub fn is_catalog(&self) -> bool {
		self.origins.iter().any(|o| matches!(o.source.as_str(), "games" | "programs" | "apps"))
	}

	pub fn first_path(&self) -> &str {
		self.origins.first().map(|o| o.path.as_str()).unwrap_or("")
	}

	/// Lowercase file name of the first origin.
	pub fn file_name(&self) -> String {
		self.first_path().rsplit(['/', '\\']).next().unwrap_or("").to_ascii_lowercase()
	}
}

fn field<'a>(line: &'a str, key: &str) -> Option<&'a str> {
	let pat = format!("\"{key}\":");
	let at = line.find(&pat)? + pat.len();
	let rest = &line[at..];
	if let Some(s) = rest.strip_prefix('"') {
		// paths never contain an escaped quote in this manifest, but backslash escapes do occur
		let mut end = 0;
		let b = s.as_bytes();
		while end < b.len() && b[end] != b'"' {
			end += if b[end] == b'\\' { 2 } else { 1 };
		}
		s.get(..end.min(s.len()))
	} else {
		rest.split([',', '}']).next()
	}
}

pub fn load_manifest(corpus: &Path) -> Result<Vec<Blob>, String> {
	let text = std::fs::read_to_string(corpus.join("manifest.jsonl")).map_err(|e| format!("{}: {e}", corpus.join("manifest.jsonl").display()))?;
	let mut by_sha: BTreeMap<String, Blob> = BTreeMap::new();
	for line in text.lines() {
		let Some(sha) = field(line, "sha256") else { continue };
		let origin = Origin {
			source: field(line, "source").unwrap_or("").to_string(),
			os: field(line, "os").unwrap_or("").to_string(),
			path: field(line, "path").unwrap_or("").replace("\\\\", "\\"),
			package: String::new(),
		};
		let mut origin = origin;
		origin.package = match origin.source.as_str() {
			"apps" => format!("apps:{}", field(line, "app").unwrap_or("")),
			"programs" => format!("programs:{}", field(line, "program").unwrap_or("")),
			"games" => format!("games:{}", origin.path.trim_start_matches("public/win32-games/").split('/').next().unwrap_or("")),
			_ => String::new(),
		};
		by_sha
			.entry(sha.to_string())
			.or_insert_with(|| Blob { sha256: sha.to_string(), origins: Vec::new() })
			.origins
			.push(origin);
	}
	Ok(by_sha.into_values().collect())
}

pub fn blob_path(corpus: &Path, sha: &str) -> PathBuf {
	corpus.join("blobs").join(&sha[..2]).join(format!("{sha}.zst"))
}

pub fn read_blob(corpus: &Path, sha: &str) -> Option<Vec<u8>> {
	let f = std::fs::File::open(blob_path(corpus, sha)).ok()?;
	zstd::stream::decode_all(f).ok()
}
