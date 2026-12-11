//! Signed-in Microsoft accounts, for online-mode servers.
//!
//! - Public details (UUID, name) are the JSON under the storage key `accounts`.
//! - Secrets (the Microsoft refresh token, the Minecraft token and when it expires, and the
//!   last ownership answer) are under `secret:<uuid>`. Upstream kept them in the system keyring;
//!   in the browser the host maps storage to `localStorage` of the vibeOS origin.

use crate::host::{is_transport, Host};
use crate::microsoft::{self, Minecraft, MsTokens, NotOwned, SignInAgain};
use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};

const ACCOUNTS_KEY: &str = "accounts";
const SECRET_PREFIX: &str = "secret:";
/// Upstream split secrets for Windows Credential Manager's 2560-byte items. Kept so a smaller
/// store (a cookie, a quota-bound key) never needs a format change.
const CHUNK: usize = 1200;
/// Renew the Minecraft token when it has less than this left.
const RENEW_BEFORE: u64 = 60 * 60;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Account {
    /// Without dashes, as Minecraft's API gives it.
    pub uuid: String,
    pub name: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Accounts {
    pub accounts: Vec<Account>,
    pub selected: Option<String>,
}

impl Accounts {
    pub fn load<H: Host>(host: &H) -> Self {
        host.storage_get(ACCOUNTS_KEY)
            .ok()
            .flatten()
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_default()
    }

    pub fn save<H: Host>(&self, host: &H) -> Result<()> {
        host.storage_set(ACCOUNTS_KEY, &serde_json::to_string(self)?)
    }

    pub fn selected(&self) -> Option<&Account> {
        let uuid = self.selected.as_deref()?;
        self.accounts.iter().find(|a| a.uuid == uuid)
    }

    /// Adds or updates an account and selects it.
    fn put(&mut self, account: Account) {
        self.selected = Some(account.uuid.clone());
        match self.accounts.iter_mut().find(|a| a.uuid == account.uuid) {
            Some(existing) => *existing = account,
            None => self.accounts.push(account),
        }
    }

    fn remove(&mut self, uuid: &str) {
        self.accounts.retain(|a| a.uuid != uuid);
        if self.selected.as_deref() == Some(uuid) {
            self.selected = self.accounts.first().map(|a| a.uuid.clone());
        }
    }
}

/// What is kept in storage for each account.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Secrets {
    pub refresh_token: String,
    pub mc_token: String,
    pub mc_expires_at: u64,
    #[serde(default)]
    pub xuid: Option<String>,
    /// The last ownership answer, so a player who passed before can still play offline.
    pub owns_java: bool,
}

fn chunk_key(uuid: &str, index: usize) -> String {
    match index {
        0 => format!("{SECRET_PREFIX}{uuid}"),
        n => format!("{SECRET_PREFIX}{uuid}.{n}"),
    }
}

pub fn load_secrets<H: Host>(host: &H, uuid: &str) -> Result<Option<Secrets>> {
    let mut text = String::new();
    for index in 0.. {
        match host.storage_get(&chunk_key(uuid, index))? {
            Some(part) => text.push_str(&part),
            None if index == 0 => return Ok(None),
            None => break,
        }
    }
    Ok(serde_json::from_str(&text).ok())
}

pub fn save_secrets<H: Host>(host: &H, uuid: &str, secrets: &Secrets) -> Result<()> {
    let text = serde_json::to_string(secrets)?;
    let parts: Vec<&str> = text
        .as_bytes()
        .chunks(CHUNK)
        .map(|c| std::str::from_utf8(c).expect("tokens are ASCII"))
        .collect();
    for (index, part) in parts.iter().enumerate() {
        host.storage_set(&chunk_key(uuid, index), part)?;
    }
    // A shorter secret than before must not pick up the old trailing chunks.
    let mut index = parts.len();
    while host.storage_get(&chunk_key(uuid, index))?.is_some() {
        host.storage_delete(&chunk_key(uuid, index))?;
        index += 1;
    }
    Ok(())
}

fn delete_secrets<H: Host>(host: &H, uuid: &str) -> Result<()> {
    let mut index = 0;
    while host.storage_get(&chunk_key(uuid, index))?.is_some() {
        host.storage_delete(&chunk_key(uuid, index))?;
        index += 1;
    }
    Ok(())
}

fn secrets_of(ms: &MsTokens, mc: &Minecraft, old_refresh: Option<&str>) -> Result<Secrets> {
    let refresh_token = ms
        .refresh_token
        .clone()
        .or_else(|| old_refresh.map(str::to_string))
        .context("Microsoft sent no refresh token")?;
    Ok(Secrets {
        refresh_token,
        mc_token: mc.access_token.clone(),
        mc_expires_at: mc.expires_at,
        xuid: mc.xuid.clone(),
        owns_java: true,
    })
}

/// Finishes a sign-in: checks the account in Minecraft's services, then saves it.
pub async fn add<H: Host>(host: &H, ms: &MsTokens) -> Result<Account> {
    let mc = microsoft::minecraft(host, &ms.access_token).await?;
    let secrets = secrets_of(ms, &mc, None)?;
    save_secrets(host, &mc.uuid, &secrets)?;
    let account = Account {
        uuid: mc.uuid,
        name: mc.name,
    };
    let mut accounts = Accounts::load(host);
    accounts.put(account.clone());
    accounts.save(host)?;
    Ok(account)
}

pub fn sign_out<H: Host>(host: &H, uuid: &str) -> Result<()> {
    delete_secrets(host, uuid)?;
    let mut accounts = Accounts::load(host);
    accounts.remove(uuid);
    accounts.save(host)
}

/// What the game needs to play online.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Session {
    pub name: String,
    pub uuid: String,
    pub access_token: String,
    pub user_type: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub xuid: Option<String>,
}

/// How a launch may go for an account.
#[derive(Debug)]
pub enum Launch {
    /// Signed in and checked now: play online.
    Online(Session),
    /// Minecraft could not be reached, but this account owned the game last time: play
    /// offline under its name.
    Offline(Account),
}

/// Checks the account before a launch: renews the Minecraft token when it is due, and asks
/// again whether the account owns the game. Without a network, the last answer stands.
pub async fn launch<H: Host>(host: &H, uuid: &str, client: &str) -> Result<Launch> {
    let accounts = Accounts::load(host);
    let Some(account) = accounts.accounts.iter().find(|a| a.uuid == uuid).cloned() else {
        bail!("That account is not signed in on this computer. Please sign in again");
    };
    let Some(mut secrets) = load_secrets(host, &account.uuid)? else {
        bail!("{} is not signed in on this computer. Please sign in again", account.name);
    };
    match check(host, &mut secrets, client).await {
        Ok(()) => {
            save_secrets(host, &account.uuid, &secrets)?;
            if !secrets.owns_java {
                bail!("{} doesn't own Minecraft: Java Edition", account.name);
            }
            Ok(Launch::Online(Session {
                name: account.name.clone(),
                uuid: account.uuid.clone(),
                access_token: secrets.mc_token,
                user_type: "msa",
                xuid: secrets.xuid,
            }))
        }
        Err(e) if e.is::<SignInAgain>() => Err(e),
        Err(e) if is_transport(&e) && secrets.owns_java => Ok(Launch::Offline(account)),
        Err(e) => Err(e),
    }
}

async fn check<H: Host>(host: &H, secrets: &mut Secrets, client: &str) -> Result<()> {
    if secrets.mc_expires_at < host.now() + RENEW_BEFORE {
        let ms = microsoft::refresh(host, &secrets.refresh_token, client).await?;
        let mc = match microsoft::minecraft(host, &ms.access_token).await {
            Ok(mc) => mc,
            Err(e) if e.is::<NotOwned>() => {
                secrets.owns_java = false;
                return Ok(());
            }
            Err(e) => return Err(e),
        };
        *secrets = secrets_of(&ms, &mc, Some(&secrets.refresh_token))?;
    } else {
        secrets.owns_java = microsoft::owns_java(host, &secrets.mc_token).await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::MemoryHost;
    use futures::executor::block_on;

    fn secrets(refresh: &str, expires: u64) -> Secrets {
        Secrets {
            refresh_token: refresh.into(),
            mc_token: "mc".into(),
            mc_expires_at: expires,
            xuid: None,
            owns_java: true,
        }
    }

    #[test]
    fn long_secrets_are_split_and_rejoined() {
        let host = MemoryHost::default();
        let long = secrets(&"r".repeat(5000), 1);
        save_secrets(&host, "u", &long).unwrap();
        assert!(host.storage_get("secret:u.4").unwrap().is_some());
        assert_eq!(load_secrets(&host, "u").unwrap(), Some(long));

        let short = secrets("short", 1);
        save_secrets(&host, "u", &short).unwrap();
        assert!(host.storage_get("secret:u.1").unwrap().is_none());
        assert_eq!(load_secrets(&host, "u").unwrap(), Some(short));

        delete_secrets(&host, "u").unwrap();
        assert_eq!(load_secrets(&host, "u").unwrap(), None);
    }

    #[test]
    fn accounts_select_and_remove() {
        let host = MemoryHost::default();
        let mut accounts = Accounts::default();
        let a = Account {
            uuid: "a".into(),
            name: "Alex".into(),
        };
        let b = Account {
            uuid: "b".into(),
            name: "Steve".into(),
        };
        accounts.put(a.clone());
        accounts.put(b.clone());
        assert_eq!(accounts.selected(), Some(&b));
        accounts.put(Account {
            uuid: "a".into(),
            name: "Alex2".into(),
        });
        assert_eq!(accounts.accounts.len(), 2);
        assert_eq!(accounts.selected().unwrap().name, "Alex2");
        accounts.save(&host).unwrap();

        save_secrets(&host, "a", &secrets("r", 1)).unwrap();
        sign_out(&host, "a").unwrap();
        assert_eq!(Accounts::load(&host).selected(), Some(&b));
        assert_eq!(load_secrets(&host, "a").unwrap(), None);
    }

    #[test]
    fn launching_a_forgotten_account_asks_to_sign_in() {
        let host = MemoryHost::default();
        let e = block_on(launch(&host, "a", microsoft::CLIENT_ID)).unwrap_err();
        assert!(e.to_string().contains("sign in again"));
    }

    #[test]
    fn offline_launch_when_minecraft_is_unreachable() {
        // No routes: every request is a transport error.
        let host = MemoryHost::default();
        host.clock.set(10);
        let mut accounts = Accounts::default();
        accounts.put(Account {
            uuid: "a".into(),
            name: "Alex".into(),
        });
        accounts.save(&host).unwrap();
        save_secrets(&host, "a", &secrets("r", 1_000_000)).unwrap();
        match block_on(launch(&host, "a", microsoft::CLIENT_ID)).unwrap() {
            Launch::Offline(account) => assert_eq!(account.name, "Alex"),
            other => panic!("expected an offline launch, got {other:?}"),
        }
    }

    #[test]
    fn online_launch_with_a_fresh_token() {
        let host = MemoryHost::default();
        host.route(
            "https://api.minecraftservices.com/entitlements/mcstore",
            200,
            &br#"{"items":[{"name":"game_minecraft"}]}"#[..],
        );
        let mut accounts = Accounts::default();
        accounts.put(Account {
            uuid: "a".into(),
            name: "Alex".into(),
        });
        accounts.save(&host).unwrap();
        save_secrets(&host, "a", &secrets("r", 1_000_000)).unwrap();
        match block_on(launch(&host, "a", microsoft::CLIENT_ID)).unwrap() {
            Launch::Online(session) => {
                assert_eq!(session.access_token, "mc");
                assert_eq!(
                    serde_json::to_string(&session).unwrap(),
                    r#"{"name":"Alex","uuid":"a","access_token":"mc","user_type":"msa"}"#
                );
            }
            other => panic!("expected an online launch, got {other:?}"),
        }
    }
}
