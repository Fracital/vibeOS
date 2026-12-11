//! The wasm-bindgen surface that src/dom/mcLauncher.ts calls. Structured values cross as JSON
//! strings; errors become thrown `Error`s carrying the whole anyhow chain.

use crate::accounts::{self, Accounts, Launch};
use crate::host::{Host, Response, TransportError};
use crate::installations::Installations;
use crate::launch::{self, LaunchOptions};
use crate::microsoft::{self, DeviceCode, MsTokens};
use crate::mojang::{self, ManifestEntry};
use crate::servers::{self, Address, Server};
use crate::settings::Settings;
use crate::{checksum, offline, skins};
use anyhow::{anyhow, Context, Result};
use js_sys::{Array, Function, Promise, Reflect, Uint8Array};
use serde::Serialize;
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;
use wasm_bindgen_futures::JsFuture;

#[wasm_bindgen(typescript_custom_section)]
const MC_HOST: &'static str = r#"
/** What the launcher backend needs from the page. */
export interface McHost {
	/** Rejects only when no answer came back (offline, relay down); 4xx and 5xx resolve. */
	fetch(method: string, url: string, headers: [string, string][], body: Uint8Array | null): Promise<{ status: number; body: Uint8Array }>;
	/** Resolves null when the file does not exist. */
	readFile(path: string): Promise<Uint8Array | null>;
	/** Creates missing parent folders. */
	writeFile(path: string, bytes: Uint8Array): Promise<void>;
	/** Resolves [] when the folder does not exist. */
	listDir(path: string): Promise<string[]>;
	storageGet(key: string): string | null;
	storageSet(key: string, value: string): void;
	storageDelete(key: string): void;
	sleep(ms: number): Promise<void>;
	progress(step: string, done: number, total: number): void;
	isCancelled(): boolean;
}
"#;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(typescript_type = "McHost")]
    pub type McHost;
}

struct JsHost {
    obj: JsValue,
}

impl JsHost {
    fn new(host: McHost) -> Self {
        JsHost { obj: host.into() }
    }

    fn method(&self, name: &str) -> Result<Function> {
        Reflect::get(&self.obj, &JsValue::from_str(name))
            .ok()
            .and_then(|f| f.dyn_into::<Function>().ok())
            .with_context(|| format!("the launcher host has no {name}()"))
    }

    fn call(&self, name: &str, args: &[JsValue]) -> Result<JsValue> {
        let array: Array = args.iter().collect();
        self.method(name)?
            .apply(&self.obj, &array)
            .map_err(|e| anyhow!("{name}() threw: {}", describe(&e)))
    }

    async fn call_async(&self, name: &str, args: &[JsValue]) -> Result<JsValue> {
        let value = self.call(name, args)?;
        JsFuture::from(Promise::resolve(&value))
            .await
            .map_err(|e| anyhow!("{name}() failed: {}", describe(&e)))
    }
}

fn describe(value: &JsValue) -> String {
    if let Some(error) = value.dyn_ref::<js_sys::Error>() {
        return String::from(error.message());
    }
    value.as_string().unwrap_or_else(|| format!("{value:?}"))
}

fn bytes_of(value: &JsValue) -> Vec<u8> {
    Uint8Array::new(value).to_vec()
}

impl Host for JsHost {
    async fn fetch(
        &self,
        method: &str,
        url: &str,
        headers: &[(String, String)],
        body: Option<Vec<u8>>,
    ) -> Result<Response> {
        let list: Array = headers
            .iter()
            .map(|(k, v)| -> JsValue {
                let pair: Array = [JsValue::from_str(k), JsValue::from_str(v)].iter().collect();
                pair.into()
            })
            .collect();
        let body = match body {
            Some(bytes) => Uint8Array::from(&bytes[..]).into(),
            None => JsValue::NULL,
        };
        let promise = self.call("fetch", &[method.into(), url.into(), list.into(), body])?;
        // A rejected fetch is a transport failure; an answer of any status is not.
        let answer = JsFuture::from(Promise::resolve(&promise))
            .await
            .map_err(|e| anyhow::Error::new(TransportError(describe(&e))))?;
        let status = Reflect::get(&answer, &"status".into())
            .ok()
            .and_then(|s| s.as_f64())
            .context("the host's fetch gave no status")? as u16;
        let body = Reflect::get(&answer, &"body".into()).unwrap_or(JsValue::NULL);
        let body = if body.is_null() || body.is_undefined() {
            Vec::new()
        } else {
            bytes_of(&body)
        };
        Ok(Response { status, body })
    }

    async fn read_file(&self, path: &str) -> Result<Option<Vec<u8>>> {
        let value = self.call_async("readFile", &[path.into()]).await?;
        Ok((!value.is_null() && !value.is_undefined()).then(|| bytes_of(&value)))
    }

    async fn write_file(&self, path: &str, bytes: &[u8]) -> Result<()> {
        self.call_async("writeFile", &[path.into(), Uint8Array::from(bytes).into()])
            .await?;
        Ok(())
    }

    async fn list_dir(&self, path: &str) -> Result<Vec<String>> {
        let value = self.call_async("listDir", &[path.into()]).await?;
        if !Array::is_array(&value) {
            return Ok(Vec::new());
        }
        Ok(Array::from(&value).iter().filter_map(|v| v.as_string()).collect())
    }

    fn storage_get(&self, key: &str) -> Result<Option<String>> {
        Ok(self.call("storageGet", &[key.into()])?.as_string())
    }

    fn storage_set(&self, key: &str, value: &str) -> Result<()> {
        self.call("storageSet", &[key.into(), value.into()])?;
        Ok(())
    }

    fn storage_delete(&self, key: &str) -> Result<()> {
        self.call("storageDelete", &[key.into()])?;
        Ok(())
    }

    async fn sleep(&self, ms: u64) {
        let _ = self.call_async("sleep", &[JsValue::from_f64(ms as f64)]).await;
    }

    fn progress(&self, step: &str, done: u64, total: u64) {
        let _ = self.call(
            "progress",
            &[step.into(), JsValue::from_f64(done as f64), JsValue::from_f64(total as f64)],
        );
    }

    fn now(&self) -> u64 {
        (js_sys::Date::now() / 1000.0) as u64
    }

    fn is_cancelled(&self) -> bool {
        self.call("isCancelled", &[])
            .ok()
            .and_then(|v| v.as_bool())
            .unwrap_or(false)
    }
}

fn js_error(e: anyhow::Error) -> JsValue {
    js_sys::Error::new(&format!("{e:#}")).into()
}

fn to_json<T: Serialize>(value: &T) -> Result<String, JsValue> {
    serde_json::to_string(value).map_err(|e| js_error(e.into()))
}

fn from_json<T: serde::de::DeserializeOwned>(text: &str, what: &str) -> Result<T, JsValue> {
    serde_json::from_str(text)
        .with_context(|| format!("bad {what} JSON"))
        .map_err(js_error)
}

// --- Versions -------------------------------------------------------------------------------

/// Mojang's version list: `{"latest":{"release","snapshot"},"versions":[{"id","type","url","sha1","releaseTime"}]}`.
#[wasm_bindgen(js_name = versionManifest)]
pub async fn version_manifest(host: McHost) -> Result<String, JsValue> {
    let host = JsHost::new(host);
    to_json(&mojang::version_manifest(&host).await.map_err(js_error)?)
}

/// Installs one manifest entry into `gameDir`; resolves `{"id","files","bytes","skipped"}`.
#[wasm_bindgen(js_name = installVersion)]
pub async fn install_version(
    host: McHost,
    manifest_entry_json: String,
    game_dir: String,
    os: String,
    jobs: u32,
) -> Result<String, JsValue> {
    let host = JsHost::new(host);
    let entry: ManifestEntry = from_json(&manifest_entry_json, "manifest entry")?;
    let os = if os.is_empty() { "windows".to_string() } else { os };
    let totals = mojang::install_version(&host, &entry, &game_dir, &os, jobs as usize)
        .await
        .map_err(js_error)?;
    to_json(&serde_json::json!({
        "id": entry.id,
        "files": totals.files,
        "bytes": totals.bytes,
        "skipped": totals.skipped,
    }))
}

/// Ids under `gameDir/versions` with both a version file and a client jar, as a JSON array.
#[wasm_bindgen(js_name = installedVersions)]
pub async fn installed_versions(host: McHost, game_dir: String) -> Result<String, JsValue> {
    let host = JsHost::new(host);
    to_json(&mojang::installed_versions(&host, &game_dir).await.map_err(js_error)?)
}

/// `{"mainClass","classpath","jvmArgs","gameArgs","assetIndex","javaMajor"}` for a version file.
#[wasm_bindgen(js_name = launchSpec)]
pub fn launch_spec(version_json: &str, options_json: &str) -> Result<String, JsValue> {
    let version: serde_json::Value = from_json(version_json, "version")?;
    let options: LaunchOptions = from_json(options_json, "launch options")?;
    to_json(&launch::launch_spec(&version, &options).map_err(js_error)?)
}

// --- Offline mode ---------------------------------------------------------------------------

#[wasm_bindgen(js_name = offlineUuid)]
pub fn offline_uuid(name: &str) -> String {
    offline::offline_uuid(name)
}

#[wasm_bindgen(js_name = validateUsername)]
pub fn validate_username(name: &str) -> Result<(), JsValue> {
    offline::validate_username(name).map_err(js_error)
}

// --- Microsoft sign-in ----------------------------------------------------------------------

fn client(custom: Option<String>) -> String {
    microsoft::client_id(custom.as_deref())
}

/// Starts a device-code sign-in; resolves DeviceCode JSON with `user_code` and `verification_uri`.
#[wasm_bindgen(js_name = msDeviceCode)]
pub async fn ms_device_code(host: McHost, client_id: Option<String>) -> Result<String, JsValue> {
    let host = JsHost::new(host);
    to_json(&microsoft::device_code(&host, &client(client_id)).await.map_err(js_error)?)
}

/// Polls until the player entered the code; resolves MsTokens JSON. Stops on `isCancelled()`.
#[wasm_bindgen(js_name = msWaitForSignIn)]
pub async fn ms_wait_for_sign_in(
    host: McHost,
    device_code_json: String,
    client_id: Option<String>,
) -> Result<String, JsValue> {
    let host = JsHost::new(host);
    let code: DeviceCode = from_json(&device_code_json, "device code")?;
    to_json(
        &microsoft::wait_for_sign_in(&host, &code, &client(client_id))
            .await
            .map_err(js_error)?,
    )
}

/// Checks the account with Xbox Live and Minecraft, stores it; resolves `{"uuid","name"}`.
#[wasm_bindgen(js_name = msAddAccount)]
pub async fn ms_add_account(host: McHost, ms_tokens_json: String) -> Result<String, JsValue> {
    let host = JsHost::new(host);
    let tokens: MsTokens = from_json(&ms_tokens_json, "Microsoft tokens")?;
    to_json(&accounts::add(&host, &tokens).await.map_err(js_error)?)
}

/// Before Play: `{"name","uuid","access_token","user_type":"msa","xuid"?}` online, or
/// `{"offline":true,"name","uuid"}` when Minecraft is unreachable but the account owned the game.
#[wasm_bindgen(js_name = msPrepareLaunch)]
pub async fn ms_prepare_launch(
    host: McHost,
    uuid: String,
    client_id: Option<String>,
) -> Result<String, JsValue> {
    let host = JsHost::new(host);
    match accounts::launch(&host, &uuid, &client(client_id)).await.map_err(js_error)? {
        Launch::Online(session) => to_json(&session),
        Launch::Offline(account) => to_json(&serde_json::json!({
            "offline": true,
            "name": account.name,
            "uuid": account.uuid,
        })),
    }
}

#[wasm_bindgen(js_name = msSignOut)]
pub fn ms_sign_out(host: McHost, uuid: &str) -> Result<(), JsValue> {
    accounts::sign_out(&JsHost::new(host), uuid).map_err(js_error)
}

/// `{"accounts":[{"uuid","name"}],"selected"}`.
#[wasm_bindgen(js_name = msAccounts)]
pub fn ms_accounts(host: McHost) -> Result<String, JsValue> {
    to_json(&Accounts::load(&JsHost::new(host)))
}

// --- Settings and installations -------------------------------------------------------------

/// Saved settings with defaults filled in and bad values fixed.
#[wasm_bindgen(js_name = loadSettings)]
pub fn load_settings(host: McHost) -> Result<String, JsValue> {
    to_json(&Settings::load(&JsHost::new(host)))
}

/// Normalizes and saves settings; returns what was saved.
#[wasm_bindgen(js_name = saveSettings)]
pub fn save_settings(host: McHost, settings_json: &str) -> Result<String, JsValue> {
    let settings = Settings::from_json(settings_json);
    settings.save(&JsHost::new(host)).map_err(js_error)?;
    to_json(&settings)
}

/// `{"custom":[{"id","name","version","gameDir"?,"ramMb"?}],"selected"}`.
#[wasm_bindgen(js_name = loadInstallations)]
pub fn load_installations(host: McHost) -> Result<String, JsValue> {
    to_json(&Installations::load(&JsHost::new(host)))
}

#[wasm_bindgen(js_name = saveInstallations)]
pub fn save_installations(host: McHost, installations_json: &str) -> Result<(), JsValue> {
    let list: Installations = from_json(installations_json, "installations")?;
    list.save(&JsHost::new(host)).map_err(js_error)
}

// --- Skins ----------------------------------------------------------------------------------

/// A 64x64 PNG of the face and hat cut from a skin PNG.
#[wasm_bindgen(js_name = headFromSkin)]
pub fn head_from_skin(png: &[u8]) -> Result<Vec<u8>, JsValue> {
    skins::head_from_skin(png).map_err(js_error)
}

/// Steve (or Alex for `slim`) out of a client jar.
#[wasm_bindgen(js_name = skinFromJar)]
pub fn skin_from_jar(jar: &[u8], slim: bool) -> Result<Vec<u8>, JsValue> {
    skins::skin_from_jar(jar, slim).map_err(js_error)
}

/// A signed-in player's skin PNG from Mojang's profile service; resolves a Uint8Array.
#[wasm_bindgen(js_name = playerSkin)]
pub async fn player_skin(host: McHost, uuid: String) -> Result<Uint8Array, JsValue> {
    let host = JsHost::new(host);
    let bytes = skins::player_skin(&host, &uuid).await.map_err(js_error)?;
    Ok(Uint8Array::from(&bytes[..]))
}

// --- Servers --------------------------------------------------------------------------------

/// `{"host","port"}` (port null when not given), or throws with a player-readable reason.
#[wasm_bindgen(js_name = parseAddress)]
pub fn parse_address(input: &str) -> Result<String, JsValue> {
    to_json(&Address::parse(input).map_err(js_error)?)
}

/// servers.dat bytes from `[{"name","ip","icon"?,"acceptTextures"?}]`.
#[wasm_bindgen(js_name = writeServersDat)]
pub fn write_servers_dat(servers_json: &str) -> Result<Vec<u8>, JsValue> {
    let list: Vec<Server> = from_json(servers_json, "servers")?;
    Ok(servers::write_servers_dat(&list))
}

#[wasm_bindgen(js_name = readServersDat)]
pub fn read_servers_dat(bytes: &[u8]) -> Result<String, JsValue> {
    to_json(&servers::read_servers_dat(bytes).map_err(js_error)?)
}

#[wasm_bindgen(js_name = sha1Hex)]
pub fn sha1_hex(bytes: &[u8]) -> String {
    checksum::sha1_hex(bytes)
}
