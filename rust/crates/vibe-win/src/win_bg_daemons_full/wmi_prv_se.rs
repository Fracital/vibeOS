//! `WmiPrvSE.exe` - WMI Provider Host.
//!
//! Models out-of-proc WMI provider host pooling, per-host memory/handle/query
//! quota enforcement, and WQL query dispatch across namespaces.

use std::collections::BTreeMap;

/// Security hosting model for a `WmiPrvSE.exe` worker process.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum WmiHostingModel {
    NetworkServiceHost,
    LocalServiceHost,
    LocalSystemHost,
    Decoupled,
}

/// Quota limits enforced by the WMI core (`__ProviderHostQuotaConfiguration`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WmiQuotaConfig {
    pub max_providers_per_host: usize,
    pub max_memory_bytes: u64,
    pub max_handles: u32,
    pub max_hosts: usize,
}

impl Default for WmiQuotaConfig {
    fn default() -> Self {
        Self {
            max_providers_per_host: 16,
            max_memory_bytes: 512 * 1024 * 1024,
            max_handles: 4096,
            max_hosts: 32,
        }
    }
}

/// Property value stored in a WMI class instance.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WmiValue {
    String(String),
    Uint32(u32),
    Uint64(u64),
    Bool(bool),
    Null,
}

impl WmiValue {
    pub fn matches_str(&self, expected: &str) -> bool {
        match self {
            Self::String(s) => s.eq_ignore_ascii_case(expected),
            Self::Uint32(n) => n.to_string() == expected,
            Self::Uint64(n) => n.to_string() == expected,
            Self::Bool(b) => (if *b { "true" } else { "false" }).eq_ignore_ascii_case(expected),
            Self::Null => expected.eq_ignore_ascii_case("null"),
        }
    }
}

/// Single WMI object instance.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WmiInstance {
    pub class_name: String,
    pub properties: BTreeMap<String, WmiValue>,
}

impl WmiInstance {
    pub fn new(class_name: impl Into<String>) -> Self {
        Self {
            class_name: class_name.into(),
            properties: BTreeMap::new(),
        }
    }

    pub fn with_prop(mut self, key: impl Into<String>, value: WmiValue) -> Self {
        self.properties.insert(key.into(), value);
        self
    }
}

/// Registered WMI provider inside a `WmiPrvSE.exe` host.
#[derive(Debug, Clone)]
pub struct WmiProvider {
    pub name: String,
    pub namespace: String,
    pub hosting_model: WmiHostingModel,
    pub memory_bytes: u64,
    pub handles: u32,
    pub instances: BTreeMap<String, Vec<WmiInstance>>,
}

impl WmiProvider {
    pub fn new(
        name: impl Into<String>,
        namespace: impl Into<String>,
        hosting_model: WmiHostingModel,
        memory_bytes: u64,
        handles: u32,
    ) -> Self {
        Self {
            name: name.into(),
            namespace: namespace.into(),
            hosting_model,
            memory_bytes,
            handles,
            instances: BTreeMap::new(),
        }
    }

    pub fn add_instance(&mut self, instance: WmiInstance) {
        self.instances
            .entry(instance.class_name.to_ascii_lowercase())
            .or_default()
            .push(instance);
    }
}

/// Single `WmiPrvSE.exe` out-of-proc host process.
#[derive(Debug, Clone)]
pub struct WmiPrvSeHost {
    pub pid: u32,
    pub hosting_model: WmiHostingModel,
    pub providers: Vec<WmiProvider>,
    pub dispatched_queries: u64,
}

impl WmiPrvSeHost {
    pub fn total_memory_bytes(&self) -> u64 {
        self.providers.iter().map(|p| p.memory_bytes).sum()
    }

    pub fn total_handles(&self) -> u32 {
        self.providers
            .iter()
            .fold(0u32, |acc, p| acc.saturating_add(p.handles))
    }
}

/// Error returned by `WmiPrvSE.exe` pool operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WmiError {
    QuotaExceeded(&'static str),
    InvalidQuery(String),
    NamespaceNotFound(String),
}

/// Pool of `WmiPrvSE.exe` out-of-proc provider hosts.
#[derive(Debug, Clone)]
pub struct WmiPrvSePool {
    pub quota: WmiQuotaConfig,
    pub hosts: Vec<WmiPrvSeHost>,
    next_pid: u32,
}

impl Default for WmiPrvSePool {
    fn default() -> Self {
        Self::new(WmiQuotaConfig::default())
    }
}

impl WmiPrvSePool {
    pub fn new(quota: WmiQuotaConfig) -> Self {
        Self {
            quota,
            hosts: Vec::new(),
            next_pid: 2400,
        }
    }

    /// Registers a provider into a matching host process, spawning a new `WmiPrvSE.exe` if needed.
    pub fn register_provider(&mut self, provider: WmiProvider) -> Result<u32, WmiError> {
        if provider.memory_bytes > self.quota.max_memory_bytes {
            return Err(WmiError::QuotaExceeded("MemoryPerHost"));
        }
        if provider.handles > self.quota.max_handles {
            return Err(WmiError::QuotaExceeded("HandlesPerHost"));
        }

        for host in &mut self.hosts {
            if host.hosting_model == provider.hosting_model
                && host.providers.len() < self.quota.max_providers_per_host
                && host.total_memory_bytes().saturating_add(provider.memory_bytes)
                    <= self.quota.max_memory_bytes
                && host.total_handles().saturating_add(provider.handles) <= self.quota.max_handles
            {
                host.providers.push(provider);
                return Ok(host.pid);
            }
        }

        if self.hosts.len() >= self.quota.max_hosts {
            return Err(WmiError::QuotaExceeded("ProcessLimitAllHosts"));
        }
        let pid = self.next_pid;
        self.next_pid += 4;
        let model = provider.hosting_model;
        self.hosts.push(WmiPrvSeHost {
            pid,
            hosting_model: model,
            providers: vec![provider],
            dispatched_queries: 0,
        });
        Ok(pid)
    }

    /// Dispatches a WQL query of the form `SELECT * FROM <Class> [WHERE <Prop>=<Val>]`.
    pub fn exec_wql(&mut self, namespace: &str, wql: &str) -> Result<Vec<WmiInstance>, WmiError> {
        let (class_name, filter) = parse_wql(wql)?;
        let class_key = class_name.to_ascii_lowercase();
        let mut results = Vec::new();
        let mut ns_found = false;

        for host in &mut self.hosts {
            let mut host_matched = false;
            for provider in &host.providers {
                if provider.namespace.eq_ignore_ascii_case(namespace) {
                    ns_found = true;
                    if let Some(list) = provider.instances.get(&class_key) {
                        host_matched = true;
                        for inst in list {
                            if let Some((ref prop, ref expected)) = filter {
                                let matched = inst
                                    .properties
                                    .iter()
                                    .find(|(k, _)| k.eq_ignore_ascii_case(prop))
                                    .map_or(false, |(_, v)| v.matches_str(expected));
                                if matched {
                                    results.push(inst.clone());
                                }
                            } else {
                                results.push(inst.clone());
                            }
                        }
                    }
                }
            }
            if host_matched {
                host.dispatched_queries += 1;
            }
        }

        if !ns_found {
            return Err(WmiError::NamespaceNotFound(namespace.to_string()));
        }
        Ok(results)
    }
}

fn parse_wql(wql: &str) -> Result<(String, Option<(String, String)>), WmiError> {
    let tokens: Vec<&str> = wql.split_whitespace().collect();
    let from_pos = tokens
        .iter()
        .position(|t| t.eq_ignore_ascii_case("FROM"))
        .ok_or_else(|| WmiError::InvalidQuery(wql.to_string()))?;
    let class_name = tokens
        .get(from_pos + 1)
        .ok_or_else(|| WmiError::InvalidQuery(wql.to_string()))?
        .to_string();

    if let Some(where_pos) = tokens.iter().position(|t| t.eq_ignore_ascii_case("WHERE")) {
        let rest = tokens[where_pos + 1..].join(" ");
        let (k, v) = rest
            .split_once('=')
            .ok_or_else(|| WmiError::InvalidQuery(wql.to_string()))?;
        let cleaned_val = v.trim().trim_matches('\'').trim_matches('"').to_string();
        Ok((class_name, Some((k.trim().to_string(), cleaned_val))))
    } else {
        Ok((class_name, None))
    }
}
