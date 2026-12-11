//! An in-memory [`Host`] for tests: files, storage and canned HTTP answers.

use crate::host::{Host, Response, TransportError};
use anyhow::Result;
use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, HashMap};

#[derive(Default)]
pub struct MemoryHost {
    pub files: RefCell<BTreeMap<String, Vec<u8>>>,
    pub storage: RefCell<HashMap<String, String>>,
    /// url -> queue of answers; the last one repeats. A missing url is a transport error.
    pub routes: RefCell<HashMap<String, Vec<Response>>>,
    pub requests: RefCell<Vec<(String, String, Option<Vec<u8>>)>>,
    pub clock: Cell<u64>,
    pub cancelled: Cell<bool>,
}

impl MemoryHost {
    pub fn route(&self, url: &str, status: u16, body: impl Into<Vec<u8>>) {
        self.routes
            .borrow_mut()
            .entry(url.to_string())
            .or_default()
            .push(Response {
                status,
                body: body.into(),
            });
    }

    pub fn requested(&self, url: &str) -> usize {
        self.requests.borrow().iter().filter(|r| r.1 == url).count()
    }
}

impl Host for MemoryHost {
    async fn fetch(
        &self,
        method: &str,
        url: &str,
        _headers: &[(String, String)],
        body: Option<Vec<u8>>,
    ) -> Result<Response> {
        self.requests
            .borrow_mut()
            .push((method.to_string(), url.to_string(), body));
        let mut routes = self.routes.borrow_mut();
        let Some(queue) = routes.get_mut(url) else {
            return Err(TransportError(format!("no route for {url}")).into());
        };
        if queue.len() > 1 {
            Ok(queue.remove(0))
        } else {
            Ok(queue[0].clone())
        }
    }

    async fn read_file(&self, path: &str) -> Result<Option<Vec<u8>>> {
        Ok(self.files.borrow().get(path).cloned())
    }

    async fn write_file(&self, path: &str, bytes: &[u8]) -> Result<()> {
        self.files.borrow_mut().insert(path.to_string(), bytes.to_vec());
        Ok(())
    }

    async fn list_dir(&self, path: &str) -> Result<Vec<String>> {
        let prefix = format!("{}/", path.trim_end_matches('/'));
        let mut names: Vec<String> = self
            .files
            .borrow()
            .keys()
            .filter_map(|k| k.strip_prefix(&prefix))
            .map(|rest| rest.split('/').next().unwrap_or(rest).to_string())
            .collect();
        names.dedup();
        Ok(names)
    }

    fn storage_get(&self, key: &str) -> Result<Option<String>> {
        Ok(self.storage.borrow().get(key).cloned())
    }

    fn storage_set(&self, key: &str, value: &str) -> Result<()> {
        self.storage.borrow_mut().insert(key.into(), value.into());
        Ok(())
    }

    fn storage_delete(&self, key: &str) -> Result<()> {
        self.storage.borrow_mut().remove(key);
        Ok(())
    }

    async fn sleep(&self, ms: u64) {
        self.clock.set(self.clock.get() + ms.div_ceil(1000));
    }

    fn progress(&self, _step: &str, _done: u64, _total: u64) {}

    fn now(&self) -> u64 {
        self.clock.get()
    }

    fn is_cancelled(&self) -> bool {
        self.cancelled.get()
    }
}
