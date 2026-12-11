//! Minecraft: Java Edition from Mojang's servers, in the official launcher's layout:
//!
//! ```text
//! versions/<id>/<id>.json   the version file
//! versions/<id>/<id>.jar    the client
//! libraries/<maven path>    dependency jars (and natives classifiers before 1.19)
//! assets/indexes/<id>.json  the asset index
//! assets/objects/xx/<hash>  sounds, languages, textures
//! assets/log_configs/       the client's log4j configuration
//! ```
//!
//! Upstream (horizon/mojang.rs) downloaded one pinned version on threads with ureq. This works
//! for any id in the manifest, trusts the manifest's SHA-1s, and runs downloads concurrently on
//! one thread through [`Host::fetch`].

use crate::checksum::sha1_hex;
use crate::host::{self, join, Host};
use anyhow::{bail, Context, Result};
use futures::stream::{self, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const VERSIONS: &str = "https://piston-meta.mojang.com/mc/game/version_manifest_v2.json";
const OBJECTS: &str = "https://resources.download.minecraft.net";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Latest {
    pub release: String,
    pub snapshot: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ManifestEntry {
    pub id: String,
    /// `release`, `snapshot`, `old_beta` or `old_alpha`.
    #[serde(rename = "type")]
    pub kind: String,
    pub url: String,
    #[serde(default)]
    pub sha1: String,
    #[serde(rename = "releaseTime", default)]
    pub release_time: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Manifest {
    pub latest: Latest,
    pub versions: Vec<ManifestEntry>,
}

pub fn parse_manifest(bytes: &[u8]) -> Result<Manifest> {
    serde_json::from_slice(bytes).context("Mojang's version list is unreadable")
}

/// Every version Mojang publishes, newest first.
pub async fn version_manifest<H: Host>(host: &H) -> Result<Manifest> {
    parse_manifest(&host::get_ok(host, VERSIONS, "Mojang").await?)
}

// --- Rules and paths ------------------------------------------------------------------------

/// Whether a library's or argument's rules let this system use it: the last rule that matches
/// decides; with no rules, every system does. `features` lists the launcher features that are
/// on (`has_custom_resolution`); every other feature counts as off.
pub fn allowed(rules: Option<&Value>, os: &str, features: &[&str]) -> bool {
    let Some(rules) = rules.and_then(Value::as_array) else {
        return true;
    };
    let mut verdict = false;
    for rule in rules {
        if rule_matches(rule, os, features) {
            verdict = rule["action"] == "allow";
        }
    }
    verdict
}

fn rule_matches(rule: &Value, os: &str, features: &[&str]) -> bool {
    let os_rule = &rule["os"];
    if let Some(name) = os_rule["name"].as_str()
        && name != os
    {
        return false;
    }
    // The guest JVM is 64-bit, so 32-bit-only rules never match.
    if os_rule["arch"].as_str() == Some("x86") {
        return false;
    }
    if let Some(wanted) = rule["features"].as_object() {
        for (feature, value) in wanted {
            if value.as_bool() != Some(features.contains(&feature.as_str())) {
                return false;
            }
        }
    }
    true
}

/// The classifier holding a library's natives for `os`, for versions before 1.19.
pub fn native_classifier(library: &Value, os: &str) -> Option<String> {
    library["natives"][os]
        .as_str()
        .map(|key| key.replace("${arch}", "64"))
}

/// A relative path from Mojang's files, refused if it could leave its folder.
pub fn relative(path: &str) -> Result<String> {
    let ok = !path.is_empty()
        && !path.starts_with('/')
        && !path.contains('\\')
        && !path.contains(':')
        && path.split('/').all(|c| !c.is_empty() && c != "..");
    if ok {
        Ok(path.split('/').filter(|c| *c != ".").collect::<Vec<_>>().join("/"))
    } else {
        bail!("unsafe path in Mojang's files: {path}")
    }
}

/// `group:artifact:version[:classifier]` as a Maven repository path.
pub fn maven_path(name: &str) -> Option<String> {
    let mut parts = name.split(':');
    let (group, artifact, version) = (parts.next()?, parts.next()?, parts.next()?);
    let classifier = parts.next();
    let file = match classifier {
        Some(c) => format!("{artifact}-{version}-{c}.jar"),
        None => format!("{artifact}-{version}.jar"),
    };
    Some(format!("{}/{artifact}/{version}/{file}", group.replace('.', "/")))
}

fn text(value: &Value, key: &str) -> Result<String> {
    value[key]
        .as_str()
        .map(str::to_string)
        .with_context(|| format!("Mojang's files are missing {key:?}"))
}

// --- What to download -----------------------------------------------------------------------

/// One file to download and check.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct File {
    pub url: String,
    pub sha1: String,
    pub size: u64,
    pub path: String,
    /// Extra places the same bytes go (legacy and pre-1.6 asset layouts).
    pub copies: Vec<String>,
}

impl File {
    fn new(url: String, sha1: String, size: u64, path: String) -> File {
        File {
            url,
            sha1,
            size,
            path,
            copies: Vec::new(),
        }
    }

    fn from_download(value: &Value, path: String) -> Result<File> {
        Ok(File::new(
            text(value, "url")?,
            text(value, "sha1")?,
            value["size"].as_u64().unwrap_or(0),
            path,
        ))
    }
}

pub fn version_dir(game_dir: &str, id: &str) -> String {
    join(game_dir, &format!("versions/{id}"))
}

pub fn version_json_path(game_dir: &str, id: &str) -> String {
    join(&version_dir(game_dir, id), &format!("{id}.json"))
}

pub fn client_jar_path(game_dir: &str, id: &str) -> String {
    join(&version_dir(game_dir, id), &format!("{id}.jar"))
}

/// The client jar, the libraries for `os` and the logging configuration of a version file.
pub fn game_files(version: &Value, game_dir: &str, os: &str) -> Result<Vec<File>> {
    let id = text(version, "id")?;
    let client = &version["downloads"]["client"];
    let mut files = vec![File::from_download(client, client_jar_path(game_dir, &id))?];
    let libraries = version["libraries"]
        .as_array()
        .context("Minecraft's version file lists no libraries")?;
    for library in libraries.iter().filter(|l| allowed(l.get("rules"), os, &[])) {
        let native = native_classifier(library, os)
            .map(|key| &library["downloads"]["classifiers"][key.as_str()]);
        for artifact in [Some(&library["downloads"]["artifact"]), native]
            .into_iter()
            .flatten()
            .filter(|a| !a.is_null())
        {
            let path = join(game_dir, &format!("libraries/{}", relative(&text(artifact, "path")?)?));
            files.push(File::from_download(artifact, path)?);
        }
    }
    let logging = &version["logging"]["client"]["file"];
    if !logging.is_null() {
        let path = join(game_dir, &format!("assets/log_configs/{}", relative(&text(logging, "id")?)?));
        files.push(File::from_download(logging, path)?);
    }
    Ok(files)
}

/// The asset index file of a version.
pub fn asset_index_file(version: &Value, game_dir: &str) -> Result<File> {
    let index = &version["assetIndex"];
    let id = relative(&format!("{}.json", text(index, "id")?))?;
    File::from_download(index, join(game_dir, &format!("assets/indexes/{id}")))
}

/// The objects an asset index lists. Old indexes also want each object under its name:
/// `virtual` ones (1.6, "legacy") in `assets/virtual/<id>/`, `map_to_resources` ones (before
/// 1.6) in `<game>/resources/`.
pub fn asset_files(index: &Value, index_id: &str, game_dir: &str) -> Result<Vec<File>> {
    let objects = index["objects"]
        .as_object()
        .context("Minecraft's asset index lists no files")?;
    let virtual_dir = (index["virtual"] == true)
        .then(|| join(game_dir, &format!("assets/virtual/{}", relative(index_id).unwrap_or_default())));
    let resources_dir = (index["map_to_resources"] == true).then(|| join(game_dir, "resources"));
    let mut files = Vec::with_capacity(objects.len());
    for (name, object) in objects {
        let hash = text(object, "hash")?;
        if hash.len() != 40 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
            bail!("Minecraft's asset index has a bad hash");
        }
        let mut file = File::new(
            format!("{OBJECTS}/{}/{hash}", &hash[..2]),
            hash.clone(),
            object["size"].as_u64().unwrap_or(0),
            join(game_dir, &format!("assets/objects/{}/{hash}", &hash[..2])),
        );
        for dir in [&virtual_dir, &resources_dir].into_iter().flatten() {
            file.copies.push(join(dir, &relative(name)?));
        }
        files.push(file);
    }
    // Same hash listed twice (identical sounds) needs one download.
    files.sort_by(|a, b| a.path.cmp(&b.path));
    files.dedup_by(|b, a| {
        if a.path == b.path {
            a.copies.append(&mut b.copies);
            true
        } else {
            false
        }
    });
    Ok(files)
}

// --- Downloading ----------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Totals {
    pub files: u64,
    pub bytes: u64,
    pub skipped: u64,
}

impl Totals {
    fn add(&mut self, other: Totals) {
        self.files += other.files;
        self.bytes += other.bytes;
        self.skipped += other.skipped;
    }
}

/// Downloads one file unless it is already there and whole, checking its SHA-1 before it is
/// written. Returns the bytes when `keep` is set.
async fn fetch<H: Host>(host: &H, file: &File, keep: bool) -> Result<(Totals, Option<Vec<u8>>)> {
    if let Some(existing) = host.read_file(&file.path).await?
        && sha1_hex(&existing) == file.sha1
    {
        for copy in &file.copies {
            if host.read_file(copy).await?.is_none() {
                host.write_file(copy, &existing).await?;
            }
        }
        let totals = Totals {
            files: 1,
            bytes: 0,
            skipped: 1,
        };
        return Ok((totals, keep.then_some(existing)));
    }
    if !file.url.starts_with("https://") {
        bail!("refusing a download that is not HTTPS: {}", file.url);
    }
    let mut last = None;
    for _ in 0..3 {
        if host.is_cancelled() {
            bail!("Download cancelled");
        }
        match fetch_once(host, file).await {
            Ok(bytes) => {
                host.write_file(&file.path, &bytes).await?;
                for copy in &file.copies {
                    host.write_file(copy, &bytes).await?;
                }
                let totals = Totals {
                    files: 1,
                    bytes: bytes.len() as u64,
                    skipped: 0,
                };
                return Ok((totals, keep.then_some(bytes)));
            }
            Err(e) => last = Some(e),
        }
    }
    Err(last.expect("three tries ran"))
}

async fn fetch_once<H: Host>(host: &H, file: &File) -> Result<Vec<u8>> {
    let bytes = host::get_ok(host, &file.url, "Mojang")
        .await
        .context("a download from Mojang failed")?;
    if sha1_hex(&bytes) != file.sha1 {
        bail!("a file from Mojang failed its SHA-1 check: {}", file.url);
    }
    Ok(bytes)
}

/// Downloads `files`, up to `jobs` at once, reporting each finished file as `step`.
pub async fn fetch_all<H: Host>(host: &H, files: &[File], jobs: usize, step: &str) -> Result<Totals> {
    let total = files.len() as u64;
    host.progress(step, 0, total);
    let mut totals = Totals::default();
    let mut done = 0;
    let mut running = stream::iter(files.iter().map(|f| fetch(host, f, false))).buffer_unordered(jobs.max(1));
    while let Some(result) = running.next().await {
        let (one, _) = result?;
        totals.add(one);
        done += 1;
        host.progress(step, done, total);
        if host.is_cancelled() {
            bail!("Download cancelled");
        }
    }
    Ok(totals)
}

/// Installs a version from the manifest into `game_dir`: version file, client, libraries,
/// logging configuration, asset index and objects. Files already there and whole are kept, so
/// a stopped install goes on where it stopped.
pub async fn install_version<H: Host>(
    host: &H,
    entry: &ManifestEntry,
    game_dir: &str,
    os: &str,
    jobs: usize,
) -> Result<Totals> {
    let id = relative(&entry.id).with_context(|| format!("unexpected version id {:?}", entry.id))?;
    if id.contains('/') {
        bail!("unexpected version id {:?}", entry.id);
    }
    let step = format!("Downloading Minecraft {id}");
    host.progress(&step, 0, 0);
    let version_file = File::new(entry.url.clone(), entry.sha1.clone(), 0, version_json_path(game_dir, &id));
    let mut totals = Totals::default();
    let version_bytes = if entry.sha1.is_empty() {
        // Old manifests (v1) carry no hash for the version file.
        let bytes = host::get_ok(host, &entry.url, "Mojang").await?;
        host.write_file(&version_file.path, &bytes).await?;
        bytes
    } else {
        let (one, bytes) = fetch(host, &version_file, true).await?;
        totals.add(one);
        bytes.expect("kept")
    };
    let version: Value =
        serde_json::from_slice(&version_bytes).context("Minecraft's version file is unreadable")?;

    totals.add(fetch_all(host, &game_files(&version, game_dir, os)?, jobs, &step).await?);

    let index_file = asset_index_file(&version, game_dir)?;
    let (one, index_bytes) = fetch(host, &index_file, true).await?;
    totals.add(one);
    let index: Value = serde_json::from_slice(&index_bytes.expect("kept"))
        .context("Minecraft's asset index is unreadable")?;
    let index_id = text(&version["assetIndex"], "id")?;
    let objects = asset_files(&index, &index_id, game_dir)?;
    totals.add(fetch_all(host, &objects, jobs, &format!("Downloading assets for {id}")).await?);
    host.progress("Installed", 1, 1);
    Ok(totals)
}

/// Versions under `game_dir/versions` with both their version file and client jar.
pub async fn installed_versions<H: Host>(host: &H, game_dir: &str) -> Result<Vec<String>> {
    let mut ids = Vec::new();
    for id in host.list_dir(&join(game_dir, "versions")).await? {
        if relative(&id).is_err() {
            continue;
        }
        let has_json = host.read_file(&version_json_path(game_dir, &id)).await?.is_some();
        if has_json && host.read_file(&client_jar_path(game_dir, &id)).await?.is_some() {
            ids.push(id);
        }
    }
    ids.sort();
    Ok(ids)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::MemoryHost;
    use futures::executor::block_on;
    use serde_json::json;

    #[test]
    fn library_rules_follow_the_last_match() {
        let any = json!({});
        let linux_only = json!({"rules": [{"action": "allow", "os": {"name": "linux"}}]});
        let not_osx =
            json!({"rules": [{"action": "allow"}, {"action": "disallow", "os": {"name": "osx"}}]});
        assert!(allowed(any.get("rules"), "windows", &[]));
        assert!(allowed(linux_only.get("rules"), "linux", &[]));
        assert!(!allowed(linux_only.get("rules"), "windows", &[]));
        assert!(allowed(not_osx.get("rules"), "windows", &[]));
        assert!(!allowed(not_osx.get("rules"), "osx", &[]));
    }

    #[test]
    fn feature_rules() {
        let demo = json!([{"action": "allow", "features": {"is_demo_user": true}}]);
        let res = json!([{"action": "allow", "features": {"has_custom_resolution": true}}]);
        assert!(!allowed(Some(&demo), "windows", &["has_custom_resolution"]));
        assert!(allowed(Some(&res), "windows", &["has_custom_resolution"]));
        assert!(!allowed(Some(&res), "windows", &[]));
        let x86 = json!([{"action": "allow", "os": {"arch": "x86"}}]);
        assert!(!allowed(Some(&x86), "windows", &[]));
    }

    #[test]
    fn old_natives_use_this_systems_classifier() {
        let lib = json!({"natives": {"windows": "natives-windows-${arch}"}});
        assert_eq!(native_classifier(&lib, "windows").as_deref(), Some("natives-windows-64"));
        assert_eq!(native_classifier(&lib, "linux"), None);
    }

    #[test]
    fn paths_stay_inside() {
        assert_eq!(relative("a/./b.jar").unwrap(), "a/b.jar");
        assert!(relative("../x").is_err());
        assert!(relative("/etc/x").is_err());
        assert!(relative("C:\\x").is_err());
        assert!(relative("a//b").is_err());
        assert_eq!(
            maven_path("org.lwjgl.lwjgl:lwjgl:2.9.4-nightly-20150209").unwrap(),
            "org/lwjgl/lwjgl/lwjgl/2.9.4-nightly-20150209/lwjgl-2.9.4-nightly-20150209.jar"
        );
        assert_eq!(
            maven_path("org.lwjgl:lwjgl:3.3.3:natives-windows").unwrap(),
            "org/lwjgl/lwjgl/3.3.3/lwjgl-3.3.3-natives-windows.jar"
        );
    }

    #[test]
    fn reads_the_manifest() {
        let m = parse_manifest(
            br#"{"latest":{"release":"1.21.4","snapshot":"25w02a"},"versions":[
            {"id":"1.12.2","type":"release","url":"https://x/1.12.2.json","time":"t","releaseTime":"2017-09-18T08:39:46+00:00","sha1":"aa","complianceLevel":0}]}"#,
        )
        .unwrap();
        assert_eq!(m.latest.release, "1.21.4");
        assert_eq!(m.versions[0].kind, "release");
        assert_eq!(m.versions[0].sha1, "aa");
    }

    fn version_fixture(client: &[u8], lib: &[u8], index: &[u8]) -> Value {
        json!({
            "id": "1.12.2",
            "assetIndex": {"id": "1.12", "url": "https://m/index.json", "sha1": sha1_hex(index), "size": index.len()},
            "downloads": {"client": {"url": "https://m/client.jar", "sha1": sha1_hex(client), "size": client.len()}},
            "libraries": [
                {"name": "a:b:1", "downloads": {"artifact": {"path": "a/b/1/b-1.jar", "url": "https://m/b.jar", "sha1": sha1_hex(lib), "size": lib.len()}}},
                {"name": "mac:only:1", "rules": [{"action": "allow", "os": {"name": "osx"}}],
                 "downloads": {"artifact": {"path": "mac/only.jar", "url": "https://m/mac.jar", "sha1": "00", "size": 1}}}
            ]
        })
    }

    #[test]
    fn installs_a_version_and_resumes() {
        let host = MemoryHost::default();
        let (client, lib, object) = (&b"client"[..], &b"lib"[..], &b"sound"[..]);
        let hash = sha1_hex(object);
        let index = json!({"objects": {"minecraft/sounds/a.ogg": {"hash": hash, "size": 5}}, "virtual": true})
            .to_string()
            .into_bytes();
        let version = version_fixture(client, lib, &index).to_string().into_bytes();
        host.route("https://m/1.12.2.json", 200, version.clone());
        host.route("https://m/client.jar", 200, client);
        host.route("https://m/b.jar", 200, lib);
        host.route("https://m/index.json", 200, index);
        host.route(&format!("{OBJECTS}/{}/{hash}", &hash[..2]), 200, object);
        let entry = ManifestEntry {
            id: "1.12.2".into(),
            kind: "release".into(),
            url: "https://m/1.12.2.json".into(),
            sha1: sha1_hex(&version),
            release_time: String::new(),
        };
        let dir = "/home/user/.minecraft";
        let totals = block_on(install_version(&host, &entry, dir, "windows", 4)).unwrap();
        assert_eq!(totals.files, 5);
        assert_eq!(totals.skipped, 0);
        let files = host.files.borrow().clone();
        assert_eq!(files["/home/user/.minecraft/versions/1.12.2/1.12.2.jar"], client);
        assert_eq!(files["/home/user/.minecraft/libraries/a/b/1/b-1.jar"], lib);
        assert_eq!(files[&format!("{dir}/assets/objects/{}/{hash}", &hash[..2])], object);
        assert_eq!(files["/home/user/.minecraft/assets/virtual/1.12/minecraft/sounds/a.ogg"], object);
        assert!(!files.keys().any(|k| k.contains("mac")));
        assert_eq!(block_on(installed_versions(&host, dir)).unwrap(), ["1.12.2"]);

        // Everything is there: nothing is downloaded again.
        let again = block_on(install_version(&host, &entry, dir, "windows", 4)).unwrap();
        assert_eq!(again.skipped, 5);
        assert_eq!(host.requested("https://m/client.jar"), 1);
    }

    #[test]
    fn a_bad_checksum_writes_nothing() {
        let host = MemoryHost::default();
        host.route("https://m/client.jar", 200, &b"tampered"[..]);
        let file = File::new("https://m/client.jar".into(), sha1_hex(b"client"), 6, "/g/c.jar".into());
        let e = block_on(fetch_all(&host, &[file], 2, "x")).unwrap_err();
        assert!(format!("{e:#}").contains("SHA-1"));
        assert!(host.files.borrow().is_empty());
        assert_eq!(host.requested("https://m/client.jar"), 3);
    }
}
