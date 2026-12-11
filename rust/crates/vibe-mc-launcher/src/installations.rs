//! Installations: named profiles like the official launcher's Installations tab, each with a
//! version, its own game folder and memory. The built-in Default can't be removed; the others
//! are the JSON under the storage key `installations`. Removing one keeps its folder, so no
//! world is lost by accident.

use crate::host::{join, Host};
use anyhow::{bail, Result};
use serde::{Deserialize, Serialize};

pub const DEFAULT_ID: &str = "default";
/// The version the vibeOS Java runner plays; other versions reach servers through Via.
pub const DEFAULT_VERSION: &str = "1.12.2";
const KEY: &str = "installations";
const MAX_NAME: usize = 40;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Installation {
    /// A short folder-safe id. `default` is the built-in one.
    pub id: String,
    pub name: String,
    pub version: String,
    /// `None`: the settings' game folder (Default) or `<game>/instances/<id>`.
    #[serde(default)]
    pub game_dir: Option<String>,
    #[serde(default)]
    pub ram_mb: Option<u32>,
}

impl Installation {
    pub fn default_one() -> Self {
        Installation {
            id: DEFAULT_ID.into(),
            name: "Default".into(),
            version: DEFAULT_VERSION.into(),
            game_dir: None,
            ram_mb: None,
        }
    }

    pub fn is_default(&self) -> bool {
        self.id == DEFAULT_ID
    }

    /// The game folder: saves, options, logs and `servers.dat`.
    pub fn folder(&self, settings_game_dir: &str) -> String {
        match (&self.game_dir, self.is_default()) {
            (Some(dir), _) => dir.clone(),
            (None, true) => settings_game_dir.to_string(),
            (None, false) => join(settings_game_dir, &format!("instances/{}", self.id)),
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Installations {
    /// The installations a player added; Default is not stored.
    pub custom: Vec<Installation>,
    pub selected: Option<String>,
}

impl Installations {
    pub fn load<H: Host>(host: &H) -> Self {
        host.storage_get(KEY)
            .ok()
            .flatten()
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_default()
    }

    pub fn save<H: Host>(&self, host: &H) -> Result<()> {
        host.storage_set(KEY, &serde_json::to_string(self)?)
    }

    /// Default first.
    pub fn list(&self) -> Vec<Installation> {
        std::iter::once(Installation::default_one())
            .chain(self.custom.iter().cloned())
            .collect()
    }

    /// The installation Play starts; Default when none is chosen or the chosen one is gone.
    pub fn selected(&self) -> Installation {
        self.selected
            .as_deref()
            .and_then(|id| self.custom.iter().find(|i| i.id == id).cloned())
            .unwrap_or_else(Installation::default_one)
    }

    pub fn select(&mut self, id: &str) {
        self.selected = Some(id.to_string());
    }

    /// Adds an installation named "Installation N" for `version` and selects it.
    pub fn add(&mut self, version: &str) -> Installation {
        let taken = |name: &str| self.list().iter().any(|i| i.name == name);
        let name = (2..)
            .map(|n| format!("Installation {n}"))
            .find(|n| !taken(n))
            .expect("some name is free");
        let mut n = self.custom.len() + 1;
        let id = loop {
            let id = format!("installation-{n}");
            if !self.custom.iter().any(|i| i.id == id) {
                break id;
            }
            n += 1;
        };
        let installation = Installation {
            id,
            name,
            version: version.to_string(),
            game_dir: None,
            ram_mb: None,
        };
        self.custom.push(installation.clone());
        self.select(&installation.id);
        installation
    }

    pub fn rename(&mut self, id: &str, name: &str) -> Result<()> {
        let name = name.trim();
        if name.is_empty() {
            bail!("A name can't be empty");
        }
        if name.chars().count() > MAX_NAME {
            bail!("A name can be at most {MAX_NAME} characters");
        }
        match self.custom.iter_mut().find(|i| i.id == id) {
            Some(installation) => {
                installation.name = name.to_string();
                Ok(())
            }
            None => bail!("The Default installation can't be renamed"),
        }
    }

    /// Removes an installation from the list. Its folder stays.
    pub fn remove(&mut self, id: &str) {
        self.custom.retain(|i| i.id != id);
        if self.selected.as_deref() == Some(id) {
            self.selected = None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_comes_first_and_is_selected_by_default() {
        let mut list = Installations::default();
        assert_eq!(list.selected().id, DEFAULT_ID);
        assert_eq!(list.selected().version, "1.12.2");
        let added = list.add("1.20.1");
        assert_eq!(added.name, "Installation 2");
        assert_eq!(list.selected(), added);
        let names: Vec<_> = list.list().into_iter().map(|i| i.name).collect();
        assert_eq!(names, ["Default", "Installation 2"]);
    }

    #[test]
    fn rename_and_remove() {
        let mut list = Installations::default();
        let a = list.add("1.12.2");
        list.rename(&a.id, "  Survival  ").unwrap();
        assert_eq!(list.selected().name, "Survival");
        assert!(list.rename(&a.id, " ").is_err());
        assert!(list.rename(&a.id, &"x".repeat(41)).is_err());
        assert!(list.rename(DEFAULT_ID, "Mine").is_err());
        let b = list.add("1.8.9");
        assert_ne!(a.id, b.id);
        assert_eq!(b.name, "Installation 2");
        list.remove(&b.id);
        assert_eq!(list.selected().id, DEFAULT_ID);
        assert_eq!(list.list().len(), 2);
    }

    #[test]
    fn folders() {
        let dir = "/home/user/.minecraft";
        assert_eq!(Installation::default_one().folder(dir), dir);
        let mut list = Installations::default();
        let custom = list.add("1.12.2");
        assert_eq!(custom.folder(dir), format!("{dir}/instances/{}", custom.id));
    }
}
