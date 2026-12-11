//! The JVM and game arguments for a version file, as the official launcher builds them. Both
//! formats are handled: `minecraftArguments` (one string, up to 1.12.2) and `arguments.game` /
//! `arguments.jvm` with rules (1.13 and later).

use crate::host::join;
use crate::mojang::{self, allowed, maven_path, relative};
use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LaunchOptions {
    pub username: String,
    /// Dashed or plain; offline players get [`crate::offline::offline_uuid`].
    pub uuid: String,
    /// `offline` (or anything) for offline mode, the Minecraft token when signed in.
    pub access_token: String,
    /// `legacy` offline, `msa` signed in.
    pub user_type: String,
    pub game_dir: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub ram_mb: Option<u32>,
    /// Mojang's OS name for rules; `windows` by default (the vibeOS JVM is a Windows JVM).
    pub os: Option<String>,
    pub server: Option<String>,
    pub port: Option<u16>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchSpec {
    pub main_class: String,
    pub classpath: Vec<String>,
    pub jvm_args: Vec<String>,
    pub game_args: Vec<String>,
    pub asset_index: String,
    pub java_major: Option<u32>,
}

const LEGACY_JVM: [&str; 3] = ["-Djava.library.path=${natives_directory}", "-cp", "${classpath}"];

pub fn launch_spec(version: &Value, options: &LaunchOptions) -> Result<LaunchSpec> {
    let id = version["id"].as_str().context("the version file has no id")?;
    let os = options.os.as_deref().unwrap_or("windows");
    let game_dir = if options.game_dir.is_empty() {
        crate::DEFAULT_GAME_DIR
    } else {
        options.game_dir.as_str()
    };
    let main_class = version["mainClass"]
        .as_str()
        .context("the version file has no mainClass")?
        .to_string();
    let asset_index = version["assetIndex"]["id"]
        .as_str()
        .or_else(|| version["assets"].as_str())
        .unwrap_or("legacy")
        .to_string();
    let classpath = classpath(version, game_dir, os)?;
    let mut features = Vec::new();
    if options.width.is_some() && options.height.is_some() {
        features.push("has_custom_resolution");
    }

    let assets_root = join(game_dir, "assets");
    let game_assets = if asset_index == "legacy" || asset_index == "pre-1.6" {
        join(&assets_root, &format!("virtual/{asset_index}"))
    } else {
        assets_root.clone()
    };
    let size = |v: Option<u32>| v.map(|n| n.to_string()).unwrap_or_default();
    let vars: HashMap<&str, String> = HashMap::from([
        ("auth_player_name", options.username.clone()),
        ("version_name", id.to_string()),
        ("game_directory", game_dir.to_string()),
        ("assets_root", assets_root),
        ("game_assets", game_assets),
        ("assets_index_name", asset_index.clone()),
        ("auth_uuid", options.uuid.replace('-', "")),
        ("auth_access_token", options.access_token.clone()),
        ("auth_session", options.access_token.clone()),
        ("auth_xuid", String::new()),
        ("clientid", String::new()),
        ("user_type", options.user_type.clone()),
        ("version_type", version["type"].as_str().unwrap_or("release").to_string()),
        ("user_properties", "{}".to_string()),
        ("resolution_width", size(options.width)),
        ("resolution_height", size(options.height)),
        ("natives_directory", join(&mojang::version_dir(game_dir, id), "natives")),
        ("launcher_name", "vibeOS".to_string()),
        ("launcher_version", env!("CARGO_PKG_VERSION").to_string()),
        ("classpath", classpath.join(";")),
        ("classpath_separator", ";".to_string()),
        ("library_directory", join(game_dir, "libraries")),
    ]);

    let mut jvm_args = Vec::new();
    if let Some(ram) = options.ram_mb {
        jvm_args.push(format!("-Xmx{ram}M"));
    }
    let mut game_args = Vec::new();
    let arguments = &version["arguments"];
    if arguments.is_object() {
        collect(&arguments["jvm"], os, &features, &vars, &mut jvm_args);
        collect(&arguments["game"], os, &features, &vars, &mut game_args);
    } else {
        jvm_args.extend(LEGACY_JVM.iter().map(|a| substitute(a, &vars)));
        if let Some(line) = version["minecraftArguments"].as_str() {
            game_args.extend(line.split_whitespace().map(|a| substitute(a, &vars)));
        }
        // Old versions read the window size from these when given.
        if let (Some(w), Some(h)) = (options.width, options.height) {
            game_args.extend(["--width".into(), w.to_string(), "--height".into(), h.to_string()]);
        }
    }
    let logging = &version["logging"]["client"];
    if let (Some(arg), Some(file)) = (logging["argument"].as_str(), logging["file"]["id"].as_str())
        && let Ok(file) = relative(file)
    {
        let path = join(game_dir, &format!("assets/log_configs/{file}"));
        jvm_args.push(arg.replace("${path}", &path));
    }
    if let Some(server) = options.server.as_deref().filter(|s| !s.is_empty()) {
        game_args.extend(["--server".to_string(), server.to_string()]);
        game_args.extend(["--port".to_string(), options.port.unwrap_or(25565).to_string()]);
    }
    Ok(LaunchSpec {
        main_class,
        classpath,
        jvm_args,
        game_args,
        asset_index,
        java_major: version["javaVersion"]["majorVersion"].as_u64().map(|v| v as u32),
    })
}

/// Libraries allowed on `os`, then the client jar, in the official launcher's order.
pub fn classpath(version: &Value, game_dir: &str, os: &str) -> Result<Vec<String>> {
    let id = version["id"].as_str().context("the version file has no id")?;
    let mut paths = Vec::new();
    for library in version["libraries"].as_array().into_iter().flatten() {
        if !allowed(library.get("rules"), os, &[]) {
            continue;
        }
        let artifact = &library["downloads"]["artifact"];
        let path = match artifact["path"].as_str() {
            Some(p) => relative(p).ok(),
            // Natives-only entries before 1.19 have no artifact and stay off the classpath.
            None if library.get("natives").is_some() => None,
            None => library["name"].as_str().and_then(maven_path),
        };
        if let Some(path) = path {
            let full = join(game_dir, &format!("libraries/{path}"));
            if !paths.contains(&full) {
                paths.push(full);
            }
        }
    }
    paths.push(mojang::client_jar_path(game_dir, id));
    Ok(paths)
}

fn collect(
    list: &Value,
    os: &str,
    features: &[&str],
    vars: &HashMap<&str, String>,
    out: &mut Vec<String>,
) {
    for item in list.as_array().into_iter().flatten() {
        if let Some(arg) = item.as_str() {
            out.push(substitute(arg, vars));
            continue;
        }
        if !allowed(item.get("rules"), os, features) {
            continue;
        }
        match &item["value"] {
            Value::String(arg) => out.push(substitute(arg, vars)),
            Value::Array(args) => out.extend(args.iter().filter_map(Value::as_str).map(|a| substitute(a, vars))),
            _ => {}
        }
    }
}

/// Replaces every `${name}` that the launcher knows; unknown ones stay as they are.
fn substitute(arg: &str, vars: &HashMap<&str, String>) -> String {
    let mut out = String::with_capacity(arg.len());
    let mut rest = arg;
    while let Some(start) = rest.find("${") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        match after.find('}') {
            Some(end) => {
                let name = &after[..end];
                match vars.get(name) {
                    Some(value) => out.push_str(value),
                    None => out.push_str(&rest[start..start + 2 + end + 1]),
                }
                rest = &after[end + 1..];
            }
            None => {
                out.push_str(&rest[start..]);
                rest = "";
            }
        }
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn options() -> LaunchOptions {
        LaunchOptions {
            username: "Steve".into(),
            uuid: "b50ad385-829d-3141-a216-7e7d7539ba7f".into(),
            access_token: "offline".into(),
            user_type: "legacy".into(),
            game_dir: "/home/user/.minecraft".into(),
            width: Some(854),
            height: Some(480),
            ram_mb: Some(2048),
            ..Default::default()
        }
    }

    #[test]
    fn legacy_arguments() {
        let version = json!({
            "id": "1.12.2", "type": "release", "mainClass": "net.minecraft.client.main.Main",
            "assetIndex": {"id": "1.12"},
            "minecraftArguments": "--username ${auth_player_name} --version ${version_name} --gameDir ${game_directory} --assetsDir ${assets_root} --assetIndex ${assets_index_name} --uuid ${auth_uuid} --accessToken ${auth_access_token} --userType ${user_type} --versionType ${version_type}",
            "libraries": [
                {"name": "com.mojang:patchy:1.1", "downloads": {"artifact": {"path": "com/mojang/patchy/1.1/patchy-1.1.jar"}}},
                {"name": "org.lwjgl.lwjgl:lwjgl-platform:2.9.4", "natives": {"windows": "natives-windows"}, "downloads": {"classifiers": {}}},
                {"name": "ca.weblite:java-objc-bridge:1.0.0", "rules": [{"action": "allow", "os": {"name": "osx"}}], "downloads": {"artifact": {"path": "ca/x.jar"}}}
            ],
            "logging": {"client": {"argument": "-Dlog4j.configurationFile=${path}", "file": {"id": "client-1.12.xml"}}}
        });
        let mut opts = options();
        opts.server = Some("play.example.net".into());
        let spec = launch_spec(&version, &opts).unwrap();
        assert_eq!(spec.main_class, "net.minecraft.client.main.Main");
        assert_eq!(
            spec.classpath,
            [
                "/home/user/.minecraft/libraries/com/mojang/patchy/1.1/patchy-1.1.jar",
                "/home/user/.minecraft/versions/1.12.2/1.12.2.jar"
            ]
        );
        assert_eq!(spec.jvm_args[0], "-Xmx2048M");
        assert_eq!(spec.jvm_args[1], "-Djava.library.path=/home/user/.minecraft/versions/1.12.2/natives");
        assert_eq!(spec.jvm_args[3], spec.classpath.join(";"));
        assert_eq!(spec.jvm_args[4], "-Dlog4j.configurationFile=/home/user/.minecraft/assets/log_configs/client-1.12.xml");
        let args = spec.game_args.join(" ");
        assert!(args.starts_with("--username Steve --version 1.12.2 --gameDir /home/user/.minecraft"));
        assert!(args.contains("--uuid b50ad385829d3141a2167e7d7539ba7f --accessToken offline --userType legacy"));
        assert!(args.ends_with("--width 854 --height 480 --server play.example.net --port 25565"));
        assert_eq!(spec.asset_index, "1.12");
    }

    #[test]
    fn modern_arguments_with_rules() {
        let version = json!({
            "id": "1.21.4", "type": "release", "mainClass": "net.minecraft.client.main.Main",
            "assetIndex": {"id": "19"}, "javaVersion": {"majorVersion": 21},
            "arguments": {
                "game": ["--username", "${auth_player_name}", "--assetsDir", "${assets_root}",
                    {"rules": [{"action": "allow", "features": {"is_demo_user": true}}], "value": "--demo"},
                    {"rules": [{"action": "allow", "features": {"has_custom_resolution": true}}],
                     "value": ["--width", "${resolution_width}", "--height", "${resolution_height}"]}],
                "jvm": [
                    {"rules": [{"action": "allow", "os": {"name": "osx"}}], "value": ["-XstartOnFirstThread"]},
                    {"rules": [{"action": "allow", "os": {"name": "windows"}}], "value": "-XX:HeapDumpPath=MojangTricksIntelDriversForPerformance_javaw.exe_minecraft.exe.heapdump"},
                    "-Djava.library.path=${natives_directory}", "-Dminecraft.launcher.brand=${launcher_name}", "-cp", "${classpath}"]
            },
            "libraries": [
                {"name": "org.lwjgl:lwjgl:3.3.3:natives-windows", "rules": [{"action": "allow", "os": {"name": "windows"}}],
                 "downloads": {"artifact": {"path": "org/lwjgl/lwjgl/3.3.3/lwjgl-3.3.3-natives-windows.jar"}}},
                {"name": "org.lwjgl:lwjgl:3.3.3:natives-linux", "rules": [{"action": "allow", "os": {"name": "linux"}}],
                 "downloads": {"artifact": {"path": "org/lwjgl/lwjgl/3.3.3/lwjgl-3.3.3-natives-linux.jar"}}}
            ]
        });
        let spec = launch_spec(&version, &options()).unwrap();
        assert_eq!(spec.java_major, Some(21));
        assert_eq!(spec.classpath.len(), 2);
        assert!(spec.classpath[0].ends_with("natives-windows.jar"));
        assert!(!spec.jvm_args.iter().any(|a| a == "-XstartOnFirstThread"));
        assert!(spec.jvm_args.iter().any(|a| a.starts_with("-XX:HeapDumpPath")));
        assert!(spec.jvm_args.contains(&"-Dminecraft.launcher.brand=vibeOS".to_string()));
        assert_eq!(
            spec.game_args,
            ["--username", "Steve", "--assetsDir", "/home/user/.minecraft/assets", "--width", "854", "--height", "480"]
        );
    }

    #[test]
    fn unknown_placeholders_stay() {
        let vars = HashMap::from([("a", "1".to_string())]);
        assert_eq!(substitute("x${a}y${b}z${", &vars), "x1y${b}z${");
    }
}
