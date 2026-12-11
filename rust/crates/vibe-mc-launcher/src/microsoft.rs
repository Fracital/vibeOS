//! Optional Microsoft sign-in for Minecraft: Java Edition, for online-mode servers. Offline mode
//! stays the default.
//!
//! 1. Microsoft device code (`consumers` tenant, `XboxLive.signin offline_access`): the player
//!    opens microsoft.com/link and types a short code; the launcher polls for the result. This
//!    flow needs no redirect URL, so it works from any vibeOS origin.
//! 2. Xbox Live user token, then an XSTS token for `rp://api.minecraftservices.com/`.
//! 3. `login_with_xbox`: the Minecraft access token (valid for about 24 hours).
//! 4. Entitlements: the account must own Java Edition (Game Pass included).
//! 5. Profile: the player's UUID and name.
//!
//! None of these services send CORS headers for a vibeOS origin, so the browser host sends
//! these requests through the Wisp relay. The client ID is RustLauncherMC's Azure app; callers
//! may pass another one.

use crate::host::{self, Host, Response};
use anyhow::{anyhow, bail, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// RustLauncherMC's Azure app ("Personal Microsoft accounts only", public client flows on).
pub const CLIENT_ID: &str = "01fcbd6d-d954-499a-8c3a-0c837eef86ac";
const AUTHORITY: &str = "https://login.microsoftonline.com/consumers/oauth2/v2.0";
const SCOPE: &str = "XboxLive.signin offline_access";
const SERVICES: &str = "https://api.minecraftservices.com";

/// The client ID to use: `custom` when it is set, else [`CLIENT_ID`].
pub fn client_id(custom: Option<&str>) -> String {
    custom
        .filter(|id| !id.trim().is_empty())
        .unwrap_or(CLIENT_ID)
        .to_string()
}

#[derive(Debug, Deserialize)]
struct OAuthError {
    error: String,
    #[serde(default)]
    error_description: String,
}

// --- 1. Microsoft ---------------------------------------------------------------------------

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DeviceCode {
    pub device_code: String,
    /// The code the player types, such as `ABCD1234`.
    pub user_code: String,
    /// Where they type it (https://www.microsoft.com/link).
    pub verification_uri: String,
    pub expires_in: u64,
    #[serde(default = "default_interval")]
    pub interval: u64,
    /// When the code was issued (unix seconds), filled in by [`device_code`].
    #[serde(default)]
    pub issued_at: u64,
}

fn default_interval() -> u64 {
    5
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct MsTokens {
    pub access_token: String,
    #[serde(default)]
    pub refresh_token: Option<String>,
}

/// Starts a sign-in: the code to show the player.
pub async fn device_code<H: Host>(host: &H, client: &str) -> Result<DeviceCode> {
    let response = host::post_form(
        host,
        &format!("{AUTHORITY}/devicecode"),
        &[("client_id", client), ("scope", SCOPE)],
    )
    .await
    .context("could not reach Microsoft")?;
    if response.status != 200 {
        let error: OAuthError = response.json("Microsoft")?;
        return Err(app_error(&error));
    }
    let mut code: DeviceCode = response.json("Microsoft")?;
    code.issued_at = host.now();
    Ok(code)
}

/// A short message for players, with Microsoft's full description kept underneath for the log.
fn app_error(error: &OAuthError) -> anyhow::Error {
    let code = aadsts_code(&error.error_description);
    let short = match error.error.as_str() {
        "unauthorized_client" | "invalid_client" => format!(
            "Microsoft refused this launcher's sign-in app{code}. It must allow personal \
             Microsoft accounts and public client flows"
        ),
        _ => format!("Microsoft sign-in failed{code}"),
    };
    anyhow!("{}", first_line(&error.error_description)).context(short)
}

/// ` (AADSTS700016)` from a description that starts with it, else nothing.
fn aadsts_code(description: &str) -> String {
    description
        .split(':')
        .next()
        .filter(|c| c.starts_with("AADSTS") && c[6..].bytes().all(|b| b.is_ascii_digit()))
        .map(|c| format!(" ({c})"))
        .unwrap_or_default()
}

fn first_line(text: &str) -> &str {
    let line = text.lines().next().unwrap_or(text);
    // Microsoft appends "Trace ID: ..." to every description.
    line.split(" Trace ID:").next().unwrap_or(line).trim()
}

/// Waits until the player has entered the code, polling as Microsoft asks. The host's cancel
/// flag stops it.
pub async fn wait_for_sign_in<H: Host>(host: &H, code: &DeviceCode, client: &str) -> Result<MsTokens> {
    let issued = if code.issued_at > 0 { code.issued_at } else { host.now() };
    let deadline = issued + code.expires_in;
    let mut interval = code.interval.max(1);
    loop {
        // Sleep in small steps so a cancel is noticed quickly.
        let wake = host.now() + interval;
        while host.now() < wake {
            if host.is_cancelled() {
                bail!("Sign-in cancelled");
            }
            host.sleep(200).await;
        }
        if host.is_cancelled() {
            bail!("Sign-in cancelled");
        }
        if host.now() > deadline {
            bail!("The code expired. Please sign in again");
        }
        let response = host::post_form(
            host,
            &format!("{AUTHORITY}/token"),
            &[
                ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
                ("client_id", client),
                ("device_code", &code.device_code),
            ],
        )
        .await
        .context("could not reach Microsoft")?;
        if response.status == 200 {
            return response.json("Microsoft");
        }
        let error: OAuthError = response.json("Microsoft")?;
        match error.error.as_str() {
            "authorization_pending" => {}
            "slow_down" => interval += 5,
            "authorization_declined" => bail!("Sign-in was declined"),
            "expired_token" | "bad_verification_code" => {
                bail!("The code expired. Please sign in again")
            }
            _ => return Err(app_error(&error)),
        }
    }
}

/// The error for a refresh token Microsoft no longer accepts.
#[derive(Debug)]
pub struct SignInAgain;

impl std::fmt::Display for SignInAgain {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("This account's sign-in has expired. Please sign in again")
    }
}

impl std::error::Error for SignInAgain {}

/// New tokens from a refresh token.
pub async fn refresh<H: Host>(host: &H, refresh_token: &str, client: &str) -> Result<MsTokens> {
    let response = host::post_form(
        host,
        &format!("{AUTHORITY}/token"),
        &[
            ("grant_type", "refresh_token"),
            ("client_id", client),
            ("refresh_token", refresh_token),
            ("scope", SCOPE),
        ],
    )
    .await
    .context("could not reach Microsoft")?;
    if response.status == 200 {
        return response.json("Microsoft");
    }
    let error: OAuthError = response.json("Microsoft")?;
    if error.error == "invalid_grant" {
        return Err(SignInAgain.into());
    }
    Err(app_error(&error))
}

/// The error for an account that doesn't own Java Edition.
#[derive(Debug)]
pub struct NotOwned;

impl std::fmt::Display for NotOwned {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("This account doesn't own Minecraft: Java Edition")
    }
}

impl std::error::Error for NotOwned {}

// --- 2. Xbox Live ---------------------------------------------------------------------------

struct Xsts {
    token: String,
    uhs: String,
    xuid: Option<String>,
}

async fn xbox_live<H: Host>(host: &H, ms_access_token: &str) -> Result<String> {
    let response = host::post_json(
        host,
        "https://user.auth.xboxlive.com/user/authenticate",
        &json!({
            "Properties": {
                "AuthMethod": "RPS",
                "SiteName": "user.auth.xboxlive.com",
                "RpsTicket": format!("d={ms_access_token}"),
            },
            "RelyingParty": "http://auth.xboxlive.com",
            "TokenType": "JWT",
        }),
    )
    .await
    .context("could not reach Xbox Live")?;
    if response.status != 200 {
        bail!("Xbox Live refused the sign-in (HTTP {})", response.status);
    }
    let value: Value = response.json("Xbox Live")?;
    Ok(value["Token"].as_str().context("Xbox Live sent no token")?.to_string())
}

async fn xsts<H: Host>(host: &H, xbl_token: &str) -> Result<Xsts> {
    let response = host::post_json(
        host,
        "https://xsts.auth.xboxlive.com/xsts/authorize",
        &json!({
            "Properties": { "SandboxId": "RETAIL", "UserTokens": [xbl_token] },
            "RelyingParty": "rp://api.minecraftservices.com/",
            "TokenType": "JWT",
        }),
    )
    .await
    .context("could not reach Xbox Live")?;
    let value: Value = response.json("Xbox Live").unwrap_or(Value::Null);
    if response.status != 200 {
        bail!(xsts_error(value["XErr"].as_u64(), response.status));
    }
    let claims = &value["DisplayClaims"]["xui"][0];
    Ok(Xsts {
        token: value["Token"].as_str().context("Xbox Live sent no token")?.to_string(),
        uhs: claims["uhs"].as_str().context("Xbox Live sent no user hash")?.to_string(),
        xuid: claims["xid"].as_str().map(str::to_string),
    })
}

fn xsts_error(xerr: Option<u64>, status: u16) -> String {
    match xerr {
        Some(2148916233) => "This Microsoft account has no Xbox profile yet. Sign in once at \
                             xbox.com to create one, then try again"
            .into(),
        Some(2148916235) => "Xbox Live is not available in this account's country".into(),
        Some(2148916236) | Some(2148916237) => {
            "This account needs adult verification on xbox.com first".into()
        }
        Some(2148916238) => "This is a child account. An adult must add it to a Microsoft \
                             family before it can sign in"
            .into(),
        Some(code) => format!("Xbox Live refused the sign-in (error {code})"),
        None => format!("Xbox Live refused the sign-in (HTTP {status})"),
    }
}

// --- 3-5. Minecraft --------------------------------------------------------------------------

/// A signed-in Minecraft account.
#[derive(Clone, Debug)]
pub struct Minecraft {
    pub access_token: String,
    /// Unix time when `access_token` stops working.
    pub expires_at: u64,
    pub uuid: String,
    pub name: String,
    pub xuid: Option<String>,
}

async fn bearer<H: Host>(host: &H, url: &str, token: &str) -> Result<Response> {
    host::get(host, url, &[("Authorization", &format!("Bearer {token}"))])
        .await
        .context("could not reach Minecraft")
}

/// From a Microsoft access token to a Minecraft account that owns Java Edition.
pub async fn minecraft<H: Host>(host: &H, ms_access_token: &str) -> Result<Minecraft> {
    let xbl = xbox_live(host, ms_access_token).await?;
    let xsts = xsts(host, &xbl).await?;
    let response = host::post_json(
        host,
        &format!("{SERVICES}/authentication/login_with_xbox"),
        &json!({ "identityToken": format!("XBL3.0 x={};{}", xsts.uhs, xsts.token) }),
    )
    .await
    .context("could not reach Minecraft")?;
    if response.status == 403 && response.text().contains("Invalid app registration") {
        bail!("Minecraft refused this launcher's sign-in app (Invalid app registration)");
    }
    if response.status != 200 {
        bail!("Minecraft refused the sign-in (HTTP {})", response.status);
    }
    #[derive(Deserialize)]
    struct Login {
        access_token: String,
        expires_in: u64,
    }
    let login: Login = response.json("Minecraft")?;
    if !owns_java(host, &login.access_token).await? {
        return Err(NotOwned.into());
    }
    let (uuid, name) = profile(host, &login.access_token).await?;
    Ok(Minecraft {
        expires_at: host.now() + login.expires_in,
        access_token: login.access_token,
        uuid,
        name,
        xuid: xsts.xuid,
    })
}

/// Whether the account owns Java Edition, Game Pass included.
pub async fn owns_java<H: Host>(host: &H, mc_token: &str) -> Result<bool> {
    let response = bearer(host, &format!("{SERVICES}/entitlements/mcstore"), mc_token).await?;
    if response.status != 200 {
        bail!("Minecraft could not check this account's games (HTTP {})", response.status);
    }
    Ok(owns_from(&response.json("Minecraft")?))
}

fn owns_from(entitlements: &Value) -> bool {
    entitlements["items"].as_array().is_some_and(|items| {
        items.iter().any(|item| {
            matches!(item["name"].as_str(), Some("game_minecraft") | Some("product_minecraft"))
        })
    })
}

/// The account's UUID (without dashes) and name.
pub async fn profile<H: Host>(host: &H, mc_token: &str) -> Result<(String, String)> {
    let response = bearer(host, &format!("{SERVICES}/minecraft/profile"), mc_token).await?;
    if response.status == 404 {
        bail!("This account has no Minecraft profile yet. Create one on minecraft.net first");
    }
    if response.status != 200 {
        bail!("Minecraft could not read this account's profile (HTTP {})", response.status);
    }
    #[derive(Deserialize)]
    struct Profile {
        id: String,
        name: String,
    }
    let profile: Profile = response.json("Minecraft")?;
    Ok((profile.id, profile.name))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::MemoryHost;
    use futures::executor::block_on;

    #[test]
    fn ownership_includes_game_pass() {
        let owned = json!({"items": [{"name": "product_minecraft"}, {"name": "game_minecraft"}]});
        let pass = json!({"items": [{"name": "product_minecraft"}]});
        let none = json!({"items": [{"name": "product_dungeons"}]});
        assert!(owns_from(&owned));
        assert!(owns_from(&pass));
        assert!(!owns_from(&none));
        assert!(!owns_from(&json!({})));
    }

    #[test]
    fn xbox_errors_become_readable() {
        assert!(xsts_error(Some(2148916233), 401).contains("no Xbox profile"));
        assert!(xsts_error(Some(2148916238), 401).contains("child account"));
        assert!(xsts_error(Some(1), 401).contains("error 1"));
        assert!(xsts_error(None, 500).contains("HTTP 500"));
    }

    #[test]
    fn misconfigured_app_is_explained() {
        let e = OAuthError {
            error: "unauthorized_client".into(),
            error_description: "AADSTS700016: Application not found. Trace ID: abc".into(),
        };
        let error = app_error(&e);
        assert_eq!(
            error.to_string(),
            "Microsoft refused this launcher's sign-in app (AADSTS700016). It must allow \
             personal Microsoft accounts and public client flows"
        );
        let full = format!("{error:#}");
        assert!(full.contains("AADSTS700016: Application not found."));
        assert!(!full.contains("Trace ID"));
    }

    #[test]
    fn reads_a_device_code() {
        let code: DeviceCode = serde_json::from_str(
            r#"{"device_code":"d","user_code":"ABCD1234","verification_uri":"https://www.microsoft.com/link","expires_in":900}"#,
        )
        .unwrap();
        assert_eq!(code.interval, 5);
        assert_eq!(code.user_code, "ABCD1234");
    }

    #[test]
    fn the_client_id_can_be_replaced() {
        assert_eq!(client_id(None), CLIENT_ID);
        assert_eq!(client_id(Some(" ")), CLIENT_ID);
        assert_eq!(client_id(Some("other")), "other");
    }

    #[test]
    fn polls_until_the_player_signs_in() {
        let host = MemoryHost::default();
        let token = format!("{AUTHORITY}/token");
        host.route(&token, 400, &br#"{"error":"authorization_pending"}"#[..]);
        host.route(&token, 200, &br#"{"access_token":"a","refresh_token":"r"}"#[..]);
        let code = DeviceCode {
            device_code: "d".into(),
            user_code: "U".into(),
            verification_uri: "https://www.microsoft.com/link".into(),
            expires_in: 900,
            interval: 5,
            issued_at: 0,
        };
        let tokens = block_on(wait_for_sign_in(&host, &code, CLIENT_ID)).unwrap();
        assert_eq!(tokens.refresh_token.as_deref(), Some("r"));
        assert_eq!(host.requested(&token), 2);

        host.cancelled.set(true);
        let e = block_on(wait_for_sign_in(&host, &code, CLIENT_ID)).unwrap_err();
        assert!(e.to_string().contains("cancelled"));
    }

    #[test]
    fn signs_in_through_xbox_and_minecraft() {
        let host = MemoryHost::default();
        host.route(
            "https://user.auth.xboxlive.com/user/authenticate",
            200,
            &br#"{"Token":"xbl","DisplayClaims":{"xui":[{"uhs":"h"}]}}"#[..],
        );
        host.route(
            "https://xsts.auth.xboxlive.com/xsts/authorize",
            200,
            &br#"{"Token":"xsts","DisplayClaims":{"xui":[{"uhs":"h","xid":"x1"}]}}"#[..],
        );
        host.route(
            &format!("{SERVICES}/authentication/login_with_xbox"),
            200,
            &br#"{"access_token":"mc","expires_in":86400}"#[..],
        );
        host.route(
            &format!("{SERVICES}/entitlements/mcstore"),
            200,
            &br#"{"items":[{"name":"game_minecraft"}]}"#[..],
        );
        host.route(
            &format!("{SERVICES}/minecraft/profile"),
            200,
            &br#"{"id":"069a79f444e94726a5befca90e38aaf5","name":"Notch"}"#[..],
        );
        let mc = block_on(minecraft(&host, "ms")).unwrap();
        assert_eq!(mc.name, "Notch");
        assert_eq!(mc.xuid.as_deref(), Some("x1"));
        assert_eq!(mc.expires_at, 86400);
        let login = host
            .requests
            .borrow()
            .iter()
            .find(|r| r.1.ends_with("login_with_xbox"))
            .and_then(|r| r.2.clone())
            .unwrap();
        assert!(String::from_utf8(login).unwrap().contains("XBL3.0 x=h;xsts"));
    }
}
