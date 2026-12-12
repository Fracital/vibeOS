use std::collections::{BTreeMap, BTreeSet, VecDeque};

// ---------------------------------------------------------------------------
// 1. SearchIndexerDaemon (searchindexer.exe + searchhost.exe)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IndexedDocument {
    pub doc_id: u64,
    pub path: String,
    pub title: String,
    pub content_preview: String,
    pub size_bytes: u64,
    pub modified_tick: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchHit {
    pub doc_id: u64,
    pub path: String,
    pub title: String,
    pub score: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingCrawlItem {
    pub path: String,
    pub title: String,
    pub content: String,
    pub size_bytes: u64,
    pub modified_tick: u64,
}

#[derive(Debug, Clone)]
pub struct SearchIndexerDaemon {
    next_doc_id: u64,
    docs: BTreeMap<u64, IndexedDocument>,
    path_to_id: BTreeMap<String, u64>,
    doc_trigrams: BTreeMap<u64, Vec<[char; 3]>>,
    doc_prefixes: BTreeMap<u64, Vec<String>>,
    trigram_index: BTreeMap<[char; 3], BTreeSet<u64>>,
    prefix_index: BTreeMap<String, BTreeSet<u64>>,
    included_roots: Vec<String>,
    excluded_roots: Vec<String>,
    crawl_queue: VecDeque<PendingCrawlItem>,
    searchhost_active_sessions: BTreeSet<u32>,
    total_queries: u64,
}

impl Default for SearchIndexerDaemon {
    fn default() -> Self {
        Self::new()
    }
}

impl SearchIndexerDaemon {
    pub fn new() -> Self {
        Self {
            next_doc_id: 1,
            docs: BTreeMap::new(),
            path_to_id: BTreeMap::new(),
            doc_trigrams: BTreeMap::new(),
            doc_prefixes: BTreeMap::new(),
            trigram_index: BTreeMap::new(),
            prefix_index: BTreeMap::new(),
            included_roots: vec!["c:\\users\\".to_string(), "c:\\programdata\\".to_string()],
            excluded_roots: vec!["c:\\windows\\winsxs\\".to_string()],
            crawl_queue: VecDeque::new(),
            searchhost_active_sessions: BTreeSet::new(),
            total_queries: 0,
        }
    }

    pub fn add_included_root(&mut self, root: &str) {
        let norm = normalize_path(root);
        if !self.included_roots.contains(&norm) {
            self.included_roots.push(norm);
        }
    }

    pub fn add_excluded_root(&mut self, root: &str) {
        let norm = normalize_path(root);
        if !self.excluded_roots.contains(&norm) {
            self.excluded_roots.push(norm);
        }
    }

    pub fn is_path_in_scope(&self, path: &str) -> bool {
        let norm = normalize_path(path);
        if self.excluded_roots.iter().any(|ex| norm.starts_with(ex)) {
            return false;
        }
        self.included_roots.is_empty() || self.included_roots.iter().any(|inc| norm.starts_with(inc))
    }

    pub fn enqueue_crawl(&mut self, item: PendingCrawlItem) -> bool {
        if !self.is_path_in_scope(&item.path) {
            return false;
        }
        self.crawl_queue.push_back(item);
        true
    }

    pub fn process_crawl_batch(&mut self, max_items: usize) -> usize {
        let mut processed = 0;
        while processed < max_items {
            let Some(item) = self.crawl_queue.pop_front() else {
                break;
            };
            self.index_document(
                &item.path,
                &item.title,
                &item.content,
                item.size_bytes,
                item.modified_tick,
            );
            processed += 1;
        }
        processed
    }

    pub fn pending_crawl_count(&self) -> usize {
        self.crawl_queue.len()
    }

    pub fn index_document(
        &mut self,
        path: &str,
        title: &str,
        content: &str,
        size_bytes: u64,
        modified_tick: u64,
    ) -> u64 {
        let norm_path = normalize_path(path);
        if let Some(existing_id) = self.path_to_id.get(&norm_path).copied() {
            self.remove_doc_by_id(existing_id);
        }

        let doc_id = self.next_doc_id;
        self.next_doc_id += 1;

        let combined = format!("{norm_path} {} {}", title.to_lowercase(), content.to_lowercase());
        let trigrams = extract_trigrams(&combined);
        let prefixes = extract_prefixes(&combined);

        for tri in &trigrams {
            self.trigram_index.entry(*tri).or_default().insert(doc_id);
        }
        for pre in &prefixes {
            self.prefix_index.entry(pre.clone()).or_default().insert(doc_id);
        }

        let preview: String = content.chars().take(160).collect();
        self.docs.insert(
            doc_id,
            IndexedDocument {
                doc_id,
                path: path.to_string(),
                title: title.to_string(),
                content_preview: preview,
                size_bytes,
                modified_tick,
            },
        );
        self.path_to_id.insert(norm_path, doc_id);
        self.doc_trigrams.insert(doc_id, trigrams);
        self.doc_prefixes.insert(doc_id, prefixes);
        doc_id
    }

    pub fn remove_document(&mut self, path: &str) -> bool {
        let norm = normalize_path(path);
        if let Some(doc_id) = self.path_to_id.remove(&norm) {
            self.remove_doc_by_id(doc_id);
            true
        } else {
            false
        }
    }

    fn remove_doc_by_id(&mut self, doc_id: u64) {
        if let Some(doc) = self.docs.remove(&doc_id) {
            self.path_to_id.remove(&normalize_path(&doc.path));
        }
        if let Some(trigrams) = self.doc_trigrams.remove(&doc_id) {
            for tri in trigrams {
                if let Some(set) = self.trigram_index.get_mut(&tri) {
                    set.remove(&doc_id);
                    if set.is_empty() {
                        self.trigram_index.remove(&tri);
                    }
                }
            }
        }
        if let Some(prefixes) = self.doc_prefixes.remove(&doc_id) {
            for pre in prefixes {
                if let Some(set) = self.prefix_index.get_mut(&pre) {
                    set.remove(&doc_id);
                    if set.is_empty() {
                        self.prefix_index.remove(&pre);
                    }
                }
            }
        }
    }

    pub fn connect_searchhost_session(&mut self, session_id: u32) {
        self.searchhost_active_sessions.insert(session_id);
    }

    pub fn disconnect_searchhost_session(&mut self, session_id: u32) -> bool {
        self.searchhost_active_sessions.remove(&session_id)
    }

    pub fn searchhost_session_count(&self) -> usize {
        self.searchhost_active_sessions.len()
    }

    pub fn document_count(&self) -> usize {
        self.docs.len()
    }

    pub fn total_queries(&self) -> u64 {
        self.total_queries
    }

    pub fn query(&mut self, raw_query: &str, max_results: usize) -> Vec<SearchHit> {
        self.total_queries += 1;
        let q = raw_query.trim().to_lowercase();
        if q.is_empty() || max_results == 0 {
            return Vec::new();
        }

        let tokens: Vec<&str> = q
            .split(|c: char| !c.is_alphanumeric() && c != '_' && c != '.')
            .filter(|t| !t.is_empty())
            .collect();
        if tokens.is_empty() {
            return Vec::new();
        }

        let mut candidate_set: Option<BTreeSet<u64>> = None;

        for token in &tokens {
            let token_docs = self.lookup_token_candidates(token);
            candidate_set = match candidate_set {
                None => Some(token_docs),
                Some(prev) => Some(prev.intersection(&token_docs).copied().collect()),
            };
            if candidate_set.as_ref().is_some_and(BTreeSet::is_empty) {
                return Vec::new();
            }
        }

        let candidates = candidate_set.unwrap_or_default();
        let mut hits: Vec<SearchHit> = candidates
            .into_iter()
            .filter_map(|doc_id| {
                let doc = self.docs.get(&doc_id)?;
                let title_lc = doc.title.to_lowercase();
                let path_lc = doc.path.to_lowercase();
                let preview_lc = doc.content_preview.to_lowercase();
                let mut score: u32 = 10;
                for token in &tokens {
                    if title_lc == *token {
                        score += 100;
                    } else if title_lc.starts_with(token) {
                        score += 60;
                    } else if title_lc.contains(token) {
                        score += 35;
                    }
                    if path_lc.contains(token) {
                        score += 20;
                    }
                    if preview_lc.contains(token) {
                        score += 10;
                    }
                }
                Some(SearchHit {
                    doc_id,
                    path: doc.path.clone(),
                    title: doc.title.clone(),
                    score,
                })
            })
            .collect();

        hits.sort_by(|a, b| b.score.cmp(&a.score).then_with(|| a.doc_id.cmp(&b.doc_id)));
        hits.truncate(max_results);
        hits
    }

    fn lookup_token_candidates(&self, token: &str) -> BTreeSet<u64> {
        let chars: Vec<char> = token.chars().collect();
        if chars.len() < 3 {
            return self
                .prefix_index
                .get(token)
                .cloned()
                .unwrap_or_default();
        }

        let mut trigram_docs: Option<BTreeSet<u64>> = None;
        for win in chars.windows(3) {
            let key = [win[0], win[1], win[2]];
            let Some(set) = self.trigram_index.get(&key) else {
                trigram_docs = Some(BTreeSet::new());
                break;
            };
            trigram_docs = match trigram_docs {
                None => Some(set.clone()),
                Some(prev) => Some(prev.intersection(set).copied().collect()),
            };
        }

        let mut merged = trigram_docs.unwrap_or_default();
        if let Some(pref_set) = self.prefix_index.get(token) {
            merged.extend(pref_set.iter().copied());
        }
        merged
    }
}

fn normalize_path(path: &str) -> String {
    path.replace('/', "\\").to_lowercase()
}

fn extract_trigrams(text: &str) -> Vec<[char; 3]> {
    let mut set = BTreeSet::new();
    for token in text.split(|c: char| !c.is_alphanumeric() && c != '_' && c != '.') {
        let chars: Vec<char> = token.chars().collect();
        if chars.len() >= 3 {
            for w in chars.windows(3) {
                set.insert([w[0], w[1], w[2]]);
            }
        }
    }
    set.into_iter().collect()
}

fn extract_prefixes(text: &str) -> Vec<String> {
    let mut set = BTreeSet::new();
    for token in text.split(|c: char| !c.is_alphanumeric() && c != '_' && c != '.') {
        let chars: Vec<char> = token.chars().collect();
        if chars.is_empty() {
            continue;
        }
        let max_len = chars.len().min(12);
        for len in 1..=max_len {
            let prefix: String = chars[..len].iter().collect();
            set.insert(prefix);
        }
    }
    set.into_iter().collect()
}

// ---------------------------------------------------------------------------
// 2. ComAudioWmiHosts (dllhost.exe, taskhostw.exe, taskhost.exe, audiodg.exe,
//                      wmiprvse.exe, spoolsv.exe)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ComSurrogateRegistration {
    pub clsid: String,
    pub prog_id: String,
    pub dll_path: String,
    pub threading_model: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ComSurrogateInstance {
    pub instance_id: u64,
    pub clsid: String,
    pub ref_count: u32,
    pub created_tick: u64,
}

#[derive(Debug, Clone, Default)]
pub struct DllHostSurrogate {
    next_instance_id: u64,
    registry: BTreeMap<String, ComSurrogateRegistration>,
    active_instances: BTreeMap<u64, ComSurrogateInstance>,
}

impl DllHostSurrogate {
    pub fn new() -> Self {
        let mut s = Self {
            next_instance_id: 1,
            registry: BTreeMap::new(),
            active_instances: BTreeMap::new(),
        };
        s.register_clsid(ComSurrogateRegistration {
            clsid: "{3EB3C877-1F16-487C-9050-104DBCD66683}".to_string(),
            prog_id: "Shell.ThumbnailExtractor".to_string(),
            dll_path: "C:\\Windows\\System32\\thumbcache.dll".to_string(),
            threading_model: "Apartment".to_string(),
        });
        s
    }

    pub fn register_clsid(&mut self, reg: ComSurrogateRegistration) {
        self.registry.insert(reg.clsid.to_uppercase(), reg);
    }

    pub fn activate_object(&mut self, clsid: &str, tick: u64) -> Result<u64, String> {
        let key = clsid.to_uppercase();
        if !self.registry.contains_key(&key) {
            return Err(format!("REGDB_E_CLASSNOTREG: {clsid}"));
        }
        let id = self.next_instance_id;
        self.next_instance_id += 1;
        self.active_instances.insert(
            id,
            ComSurrogateInstance {
                instance_id: id,
                clsid: key,
                ref_count: 1,
                created_tick: tick,
            },
        );
        Ok(id)
    }

    pub fn add_ref(&mut self, instance_id: u64) -> Option<u32> {
        let inst = self.active_instances.get_mut(&instance_id)?;
        inst.ref_count += 1;
        Some(inst.ref_count)
    }

    pub fn release_object(&mut self, instance_id: u64) -> Option<u32> {
        let inst = self.active_instances.get_mut(&instance_id)?;
        inst.ref_count = inst.ref_count.saturating_sub(1);
        let remaining = inst.ref_count;
        if remaining == 0 {
            self.active_instances.remove(&instance_id);
        }
        Some(remaining)
    }

    pub fn active_count(&self) -> usize {
        self.active_instances.len()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskHostFlavor {
    ModernTaskHostW,
    LegacyTaskHost,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostedDllTask {
    pub task_name: String,
    pub dll_path: String,
    pub trigger_event: String,
    pub flavor: TaskHostFlavor,
    pub run_count: u64,
    pub last_exit_code: u32,
}

#[derive(Debug, Clone, Default)]
pub struct TaskHostManager {
    tasks: BTreeMap<String, HostedDllTask>,
}

impl TaskHostManager {
    pub fn new() -> Self {
        let mut mgr = Self::default();
        mgr.register_task(
            "WininetCacheTask",
            "C:\\Windows\\System32\\wininet.dll",
            "UserLogon",
            TaskHostFlavor::ModernTaskHostW,
        );
        mgr.register_task(
            "PlugAndPlayDeviceInstall",
            "C:\\Windows\\System32\\pnpui.dll",
            "DeviceArrival",
            TaskHostFlavor::LegacyTaskHost,
        );
        mgr
    }

    pub fn register_task(
        &mut self,
        task_name: &str,
        dll_path: &str,
        trigger_event: &str,
        flavor: TaskHostFlavor,
    ) {
        self.tasks.insert(
            task_name.to_string(),
            HostedDllTask {
                task_name: task_name.to_string(),
                dll_path: dll_path.to_string(),
                trigger_event: trigger_event.to_string(),
                flavor,
                run_count: 0,
                last_exit_code: 0,
            },
        );
    }

    pub fn dispatch_trigger(&mut self, event: &str, flavor_filter: Option<TaskHostFlavor>) -> Vec<String> {
        let mut executed = Vec::new();
        for task in self.tasks.values_mut() {
            if task.trigger_event == event
                && flavor_filter.map_or(true, |f| task.flavor == f)
            {
                task.run_count += 1;
                task.last_exit_code = 0;
                executed.push(task.task_name.clone());
            }
        }
        executed
    }

    pub fn task(&self, task_name: &str) -> Option<&HostedDllTask> {
        self.tasks.get(task_name)
    }

    pub fn count_by_flavor(&self, flavor: TaskHostFlavor) -> usize {
        self.tasks.values().filter(|t| t.flavor == flavor).count()
    }
}

#[derive(Debug, Clone)]
pub struct AudioStream {
    pub stream_id: u64,
    pub client_name: String,
    pub sample_rate_hz: u32,
    pub channels: u16,
    pub gain: f32,
    pub muted: bool,
    pub samples: VecDeque<f32>,
}

#[derive(Debug, Clone)]
pub struct AudioDeviceGraph {
    next_stream_id: u64,
    pub output_endpoint: String,
    pub sample_rate_hz: u32,
    pub channels: u16,
    pub master_volume: f32,
    pub master_muted: bool,
    pub apo_enhancements_enabled: bool,
    streams: BTreeMap<u64, AudioStream>,
}

impl Default for AudioDeviceGraph {
    fn default() -> Self {
        Self::new()
    }
}

impl AudioDeviceGraph {
    pub fn new() -> Self {
        Self {
            next_stream_id: 1,
            output_endpoint: "Speakers (vibeOS HD Audio)".to_string(),
            sample_rate_hz: 48_000,
            channels: 2,
            master_volume: 1.0,
            master_muted: false,
            apo_enhancements_enabled: true,
            streams: BTreeMap::new(),
        }
    }

    pub fn open_stream(&mut self, client_name: &str, gain: f32) -> u64 {
        let id = self.next_stream_id;
        self.next_stream_id += 1;
        self.streams.insert(
            id,
            AudioStream {
                stream_id: id,
                client_name: client_name.to_string(),
                sample_rate_hz: self.sample_rate_hz,
                channels: self.channels,
                gain: gain.clamp(0.0, 2.0),
                muted: false,
                samples: VecDeque::new(),
            },
        );
        id
    }

    pub fn close_stream(&mut self, stream_id: u64) -> bool {
        self.streams.remove(&stream_id).is_some()
    }

    pub fn set_stream_mute(&mut self, stream_id: u64, muted: bool) -> bool {
        if let Some(s) = self.streams.get_mut(&stream_id) {
            s.muted = muted;
            true
        } else {
            false
        }
    }

    pub fn push_samples(&mut self, stream_id: u64, pcm: &[f32]) -> bool {
        if let Some(s) = self.streams.get_mut(&stream_id) {
            s.samples.extend(pcm.iter().copied());
            true
        } else {
            false
        }
    }

    pub fn mix_samples(&mut self, sample_count: usize) -> Vec<f32> {
        let mut out = vec![0.0_f32; sample_count];
        for stream in self.streams.values_mut() {
            for dst in &mut out {
                let sample = stream.samples.pop_front().unwrap_or(0.0);
                if !stream.muted {
                    *dst += sample * stream.gain;
                }
            }
        }
        if self.master_muted {
            out.fill(0.0);
        } else {
            let mv = self.master_volume.clamp(0.0, 1.0);
            for s in &mut out {
                *s = (*s * mv).clamp(-1.0, 1.0);
            }
        }
        out
    }

    pub fn active_stream_count(&self) -> usize {
        self.streams.len()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WmiInstance {
    pub namespace: String,
    pub class_name: String,
    pub properties: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Default)]
pub struct WmiProviderHost {
    instances: Vec<WmiInstance>,
}

impl WmiProviderHost {
    pub fn new() -> Self {
        let mut host = Self::default();
        let mut os_props = BTreeMap::new();
        os_props.insert("Caption".to_string(), "vibeOS NT Workstation".to_string());
        os_props.insert("Version".to_string(), "10.0.22631".to_string());
        os_props.insert("OSArchitecture".to_string(), "64-bit".to_string());
        host.register_instance("root\\cimv2", "Win32_OperatingSystem", os_props);

        let mut cpu_props = BTreeMap::new();
        cpu_props.insert("DeviceID".to_string(), "CPU0".to_string());
        cpu_props.insert("Name".to_string(), "vibeCPU x86_64".to_string());
        cpu_props.insert("NumberOfCores".to_string(), "4".to_string());
        host.register_instance("root\\cimv2", "Win32_Processor", cpu_props);

        host
    }

    pub fn register_instance(
        &mut self,
        namespace: &str,
        class_name: &str,
        properties: BTreeMap<String, String>,
    ) {
        self.instances.push(WmiInstance {
            namespace: namespace.to_lowercase(),
            class_name: class_name.to_string(),
            properties,
        });
    }

    pub fn query_wql(&self, namespace: &str, wql: &str) -> Result<Vec<BTreeMap<String, String>>, String> {
        let ns = namespace.to_lowercase();
        let trimmed = wql.trim();
        let upper = trimmed.to_uppercase();
        if !upper.starts_with("SELECT ") {
            return Err("WBEM_E_INVALID_QUERY: expected SELECT".to_string());
        }
        let Some(from_idx) = upper.find(" FROM ") else {
            return Err("WBEM_E_INVALID_QUERY: missing FROM".to_string());
        };
        let fields_raw = trimmed[7..from_idx].trim();
        let after_from = trimmed[from_idx + 6..].trim();
        let after_from_upper = after_from.to_uppercase();

        let (class_name, where_clause) = if let Some(where_idx) = after_from_upper.find(" WHERE ") {
            (
                after_from[..where_idx].trim(),
                Some(after_from[where_idx + 7..].trim()),
            )
        } else {
            (after_from, None)
        };

        let filter: Option<(String, String)> = if let Some(clause) = where_clause {
            let mut parts = clause.splitn(2, '=');
            let k = parts.next().unwrap_or("").trim().to_string();
            let v = parts
                .next()
                .unwrap_or("")
                .trim()
                .trim_matches('\'')
                .trim_matches('"')
                .to_string();
            Some((k, v))
        } else {
            None
        };

        let select_all = fields_raw == "*";
        let selected_fields: Vec<String> = if select_all {
            Vec::new()
        } else {
            fields_raw
                .split(',')
                .map(|f| f.trim().to_string())
                .filter(|f| !f.is_empty())
                .collect()
        };

        let mut rows = Vec::new();
        for inst in &self.instances {
            if inst.namespace != ns || !inst.class_name.eq_ignore_ascii_case(class_name) {
                continue;
            }
            if let Some((ref fk, ref fv)) = filter {
                let matched = inst
                    .properties
                    .iter()
                    .any(|(k, v)| k.eq_ignore_ascii_case(fk) && v == fv);
                if !matched {
                    continue;
                }
            }
            if select_all {
                rows.push(inst.properties.clone());
            } else {
                let mut proj = BTreeMap::new();
                for field in &selected_fields {
                    if let Some((k, v)) = inst
                        .properties
                        .iter()
                        .find(|(k, _)| k.eq_ignore_ascii_case(field))
                    {
                        proj.insert(k.clone(), v.clone());
                    }
                }
                rows.push(proj);
            }
        }
        Ok(rows)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PrintJobStatus {
    Spooling,
    Queued,
    Printing,
    Paused,
    Completed,
    Cancelled,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PrintJob {
    pub job_id: u64,
    pub printer_name: String,
    pub document_name: String,
    pub pages: u32,
    pub status: PrintJobStatus,
}

#[derive(Debug, Clone)]
pub struct PrintSpoolerDaemon {
    next_job_id: u64,
    printers: BTreeSet<String>,
    jobs: BTreeMap<u64, PrintJob>,
    queue: VecDeque<u64>,
}

impl Default for PrintSpoolerDaemon {
    fn default() -> Self {
        Self::new()
    }
}

impl PrintSpoolerDaemon {
    pub fn new() -> Self {
        let mut printers = BTreeSet::new();
        printers.insert("Microsoft Print to PDF".to_string());
        printers.insert("Microsoft XPS Document Writer".to_string());
        Self {
            next_job_id: 1,
            printers,
            jobs: BTreeMap::new(),
            queue: VecDeque::new(),
        }
    }

    pub fn add_printer(&mut self, name: &str) {
        self.printers.insert(name.to_string());
    }

    pub fn submit_job(&mut self, printer_name: &str, document_name: &str, pages: u32) -> Result<u64, String> {
        if !self.printers.contains(printer_name) {
            return Err(format!("ERROR_INVALID_PRINTER_NAME: {printer_name}"));
        }
        let id = self.next_job_id;
        self.next_job_id += 1;
        self.jobs.insert(
            id,
            PrintJob {
                job_id: id,
                printer_name: printer_name.to_string(),
                document_name: document_name.to_string(),
                pages: pages.max(1),
                status: PrintJobStatus::Queued,
            },
        );
        self.queue.push_back(id);
        Ok(id)
    }

    pub fn pause_job(&mut self, job_id: u64) -> bool {
        if let Some(job) = self.jobs.get_mut(&job_id) {
            if job.status == PrintJobStatus::Queued || job.status == PrintJobStatus::Printing {
                job.status = PrintJobStatus::Paused;
                return true;
            }
        }
        false
    }

    pub fn resume_job(&mut self, job_id: u64) -> bool {
        if let Some(job) = self.jobs.get_mut(&job_id) {
            if job.status == PrintJobStatus::Paused {
                job.status = PrintJobStatus::Queued;
                return true;
            }
        }
        false
    }

    pub fn cancel_job(&mut self, job_id: u64) -> bool {
        if let Some(job) = self.jobs.get_mut(&job_id) {
            job.status = PrintJobStatus::Cancelled;
            return true;
        }
        false
    }

    pub fn process_next_job(&mut self) -> Option<u64> {
        let len = self.queue.len();
        for _ in 0..len {
            let job_id = self.queue.pop_front()?;
            let status = self.jobs.get(&job_id).map(|j| j.status);
            match status {
                Some(PrintJobStatus::Queued) => {
                    if let Some(job) = self.jobs.get_mut(&job_id) {
                        job.status = PrintJobStatus::Completed;
                    }
                    return Some(job_id);
                }
                Some(PrintJobStatus::Paused) => {
                    self.queue.push_back(job_id);
                }
                _ => {}
            }
        }
        None
    }

    pub fn job(&self, job_id: u64) -> Option<&PrintJob> {
        self.jobs.get(&job_id)
    }
}

#[derive(Debug, Clone, Default)]
pub struct ComAudioWmiHosts {
    pub dllhost: DllHostSurrogate,
    pub taskhost: TaskHostManager,
    pub audiodg: AudioDeviceGraph,
    pub wmiprvse: WmiProviderHost,
    pub spoolsv: PrintSpoolerDaemon,
}

impl ComAudioWmiHosts {
    pub fn new() -> Self {
        Self {
            dllhost: DllHostSurrogate::new(),
            taskhost: TaskHostManager::new(),
            audiodg: AudioDeviceGraph::new(),
            wmiprvse: WmiProviderHost::new(),
            spoolsv: PrintSpoolerDaemon::new(),
        }
    }
}

// ---------------------------------------------------------------------------
// 3. MaintenanceStorageDaemons (trustedinstaller.exe, tiworker.exe, sppsvc.exe,
//                               vds.exe, vssvc.exe, alg.exe, msdtc.exe, lsaiso.exe)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CbsPackageState {
    Staged,
    Installed,
    Uninstalled,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CbsPackage {
    pub package_identity: String,
    pub version: String,
    pub state: CbsPackageState,
}

#[derive(Debug, Clone, Default)]
pub struct CbsServicingDaemon {
    packages: BTreeMap<String, CbsPackage>,
    pub tiworker_active: bool,
    pub completed_transactions: u64,
}

impl CbsServicingDaemon {
    pub fn new() -> Self {
        let mut cbs = Self::default();
        cbs.packages.insert(
            "Microsoft-Windows-Foundation-Package".to_string(),
            CbsPackage {
                package_identity: "Microsoft-Windows-Foundation-Package".to_string(),
                version: "10.0.22631.1".to_string(),
                state: CbsPackageState::Installed,
            },
        );
        cbs
    }

    pub fn stage_package(&mut self, identity: &str, version: &str) {
        self.tiworker_active = true;
        self.packages.insert(
            identity.to_string(),
            CbsPackage {
                package_identity: identity.to_string(),
                version: version.to_string(),
                state: CbsPackageState::Staged,
            },
        );
        self.completed_transactions += 1;
        self.tiworker_active = false;
    }

    pub fn install_package(&mut self, identity: &str) -> Result<(), String> {
        let Some(pkg) = self.packages.get_mut(identity) else {
            return Err(format!("CBS_E_UNKNOWN_UPDATE: {identity}"));
        };
        self.tiworker_active = true;
        pkg.state = CbsPackageState::Installed;
        self.completed_transactions += 1;
        self.tiworker_active = false;
        Ok(())
    }

    pub fn uninstall_package(&mut self, identity: &str) -> Result<(), String> {
        let Some(pkg) = self.packages.get_mut(identity) else {
            return Err(format!("CBS_E_UNKNOWN_UPDATE: {identity}"));
        };
        self.tiworker_active = true;
        pkg.state = CbsPackageState::Uninstalled;
        self.completed_transactions += 1;
        self.tiworker_active = false;
        Ok(())
    }

    pub fn query_package(&self, identity: &str) -> Option<&CbsPackage> {
        self.packages.get(identity)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LicenseStatus {
    GenuineLicensed,
    GracePeriod,
    Notification,
}

#[derive(Debug, Clone)]
pub struct SoftwareProtectionDaemon {
    pub sku_name: String,
    pub partial_product_key: String,
    pub status: LicenseStatus,
    pub grace_minutes_remaining: u32,
}

impl Default for SoftwareProtectionDaemon {
    fn default() -> Self {
        Self::new()
    }
}

impl SoftwareProtectionDaemon {
    pub fn new() -> Self {
        Self {
            sku_name: "vibeOS Professional Workstation".to_string(),
            partial_product_key: "VIBE0".to_string(),
            status: LicenseStatus::GenuineLicensed,
            grace_minutes_remaining: 0,
        }
    }

    pub fn install_product_key(&mut self, key: &str) -> Result<(), String> {
        let clean: String = key.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
        if clean.len() < 5 {
            return Err("SL_E_INVALID_PRODUCT_KEY".to_string());
        }
        self.partial_product_key = clean[clean.len() - 5..].to_uppercase();
        self.status = LicenseStatus::GenuineLicensed;
        self.grace_minutes_remaining = 0;
        Ok(())
    }

    pub fn is_genuine(&self) -> bool {
        self.status == LicenseStatus::GenuineLicensed
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VirtualPartition {
    pub partition_index: u32,
    pub size_mb: u64,
    pub filesystem: String,
    pub drive_letter: Option<char>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VirtualDisk {
    pub disk_id: u32,
    pub size_mb: u64,
    pub gpt: bool,
    pub partitions: Vec<VirtualPartition>,
}

#[derive(Debug, Clone)]
pub struct VirtualDiskService {
    next_disk_id: u32,
    disks: BTreeMap<u32, VirtualDisk>,
}

impl Default for VirtualDiskService {
    fn default() -> Self {
        Self::new()
    }
}

impl VirtualDiskService {
    pub fn new() -> Self {
        let mut vds = Self {
            next_disk_id: 1,
            disks: BTreeMap::new(),
        };
        vds.disks.insert(
            0,
            VirtualDisk {
                disk_id: 0,
                size_mb: 65_536,
                gpt: true,
                partitions: vec![VirtualPartition {
                    partition_index: 1,
                    size_mb: 65_536,
                    filesystem: "NTFS".to_string(),
                    drive_letter: Some('C'),
                }],
            },
        );
        vds
    }

    pub fn attach_disk(&mut self, size_mb: u64, gpt: bool) -> u32 {
        let id = self.next_disk_id;
        self.next_disk_id += 1;
        self.disks.insert(
            id,
            VirtualDisk {
                disk_id: id,
                size_mb,
                gpt,
                partitions: Vec::new(),
            },
        );
        id
    }

    pub fn create_partition(
        &mut self,
        disk_id: u32,
        size_mb: u64,
        filesystem: &str,
        drive_letter: Option<char>,
    ) -> Result<u32, String> {
        let Some(disk) = self.disks.get_mut(&disk_id) else {
            return Err(format!("VDS_E_OBJECT_NOT_FOUND: disk {disk_id}"));
        };
        let used: u64 = disk.partitions.iter().map(|p| p.size_mb).sum();
        if used + size_mb > disk.size_mb {
            return Err("VDS_E_NOT_ENOUGH_SPACE".to_string());
        }
        let idx = (disk.partitions.len() as u32) + 1;
        disk.partitions.push(VirtualPartition {
            partition_index: idx,
            size_mb,
            filesystem: filesystem.to_string(),
            drive_letter: drive_letter.map(|c| c.to_ascii_uppercase()),
        });
        Ok(idx)
    }

    pub fn disk(&self, disk_id: u32) -> Option<&VirtualDisk> {
        self.disks.get(&disk_id)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShadowCopySnapshot {
    pub snapshot_id: u64,
    pub set_id: u64,
    pub volume: String,
    pub created_tick: u64,
}

#[derive(Debug, Clone, Default)]
pub struct VolumeShadowCopyDaemon {
    next_set_id: u64,
    next_snapshot_id: u64,
    pending_sets: BTreeMap<u64, Vec<String>>,
    snapshots: BTreeMap<u64, ShadowCopySnapshot>,
}

impl VolumeShadowCopyDaemon {
    pub fn new() -> Self {
        Self {
            next_set_id: 1,
            next_snapshot_id: 1,
            pending_sets: BTreeMap::new(),
            snapshots: BTreeMap::new(),
        }
    }

    pub fn start_snapshot_set(&mut self) -> u64 {
        let set_id = self.next_set_id;
        self.next_set_id += 1;
        self.pending_sets.insert(set_id, Vec::new());
        set_id
    }

    pub fn add_volume_to_set(&mut self, set_id: u64, volume: &str) -> Result<(), String> {
        let Some(vols) = self.pending_sets.get_mut(&set_id) else {
            return Err(format!("VSS_E_BAD_STATE: unknown set {set_id}"));
        };
        vols.push(volume.to_string());
        Ok(())
    }

    pub fn commit_snapshot_set(&mut self, set_id: u64, tick: u64) -> Result<Vec<u64>, String> {
        let Some(vols) = self.pending_sets.remove(&set_id) else {
            return Err(format!("VSS_E_BAD_STATE: unknown set {set_id}"));
        };
        let mut created = Vec::new();
        for volume in vols {
            let sid = self.next_snapshot_id;
            self.next_snapshot_id += 1;
            self.snapshots.insert(
                sid,
                ShadowCopySnapshot {
                    snapshot_id: sid,
                    set_id,
                    volume,
                    created_tick: tick,
                },
            );
            created.push(sid);
        }
        Ok(created)
    }

    pub fn delete_snapshot(&mut self, snapshot_id: u64) -> bool {
        self.snapshots.remove(&snapshot_id).is_some()
    }

    pub fn snapshot_count(&self) -> usize {
        self.snapshots.len()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AlgPinhole {
    pub pinhole_id: u64,
    pub protocol: String,
    pub internal_port: u16,
    pub external_port: u16,
}

#[derive(Debug, Clone, Default)]
pub struct ApplicationLayerGateway {
    next_id: u64,
    pinholes: BTreeMap<u64, AlgPinhole>,
}

impl ApplicationLayerGateway {
    pub fn new() -> Self {
        Self {
            next_id: 1,
            pinholes: BTreeMap::new(),
        }
    }

    pub fn open_pinhole(&mut self, protocol: &str, internal_port: u16, external_port: u16) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        self.pinholes.insert(
            id,
            AlgPinhole {
                pinhole_id: id,
                protocol: protocol.to_uppercase(),
                internal_port,
                external_port,
            },
        );
        id
    }

    pub fn close_pinhole(&mut self, pinhole_id: u64) -> bool {
        self.pinholes.remove(&pinhole_id).is_some()
    }

    pub fn active_pinhole_count(&self) -> usize {
        self.pinholes.len()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DtcTxState {
    Active,
    Prepared,
    Committed,
    Aborted,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DtcTransaction {
    pub tx_id: u64,
    pub state: DtcTxState,
    pub enlisted_resources: Vec<String>,
    pub prepared_resources: BTreeSet<String>,
}

#[derive(Debug, Clone, Default)]
pub struct DistributedTransactionCoordinator {
    next_tx_id: u64,
    txs: BTreeMap<u64, DtcTransaction>,
}

impl DistributedTransactionCoordinator {
    pub fn new() -> Self {
        Self {
            next_tx_id: 1,
            txs: BTreeMap::new(),
        }
    }

    pub fn begin_transaction(&mut self) -> u64 {
        let id = self.next_tx_id;
        self.next_tx_id += 1;
        self.txs.insert(
            id,
            DtcTransaction {
                tx_id: id,
                state: DtcTxState::Active,
                enlisted_resources: Vec::new(),
                prepared_resources: BTreeSet::new(),
            },
        );
        id
    }

    pub fn enlist_resource(&mut self, tx_id: u64, resource_manager: &str) -> Result<(), String> {
        let Some(tx) = self.txs.get_mut(&tx_id) else {
            return Err(format!("XACT_E_NOTRANSACTION: {tx_id}"));
        };
        if tx.state != DtcTxState::Active {
            return Err("XACT_E_WRONGSTATE".to_string());
        }
        tx.enlisted_resources.push(resource_manager.to_string());
        Ok(())
    }

    pub fn vote_prepare(&mut self, tx_id: u64, resource_manager: &str, ok: bool) -> Result<DtcTxState, String> {
        let Some(tx) = self.txs.get_mut(&tx_id) else {
            return Err(format!("XACT_E_NOTRANSACTION: {tx_id}"));
        };
        if tx.state != DtcTxState::Active {
            return Err("XACT_E_WRONGSTATE".to_string());
        }
        if !ok {
            tx.state = DtcTxState::Aborted;
            return Ok(tx.state);
        }
        tx.prepared_resources.insert(resource_manager.to_string());
        if tx.enlisted_resources.iter().all(|r| tx.prepared_resources.contains(r)) {
            tx.state = DtcTxState::Prepared;
        }
        Ok(tx.state)
    }

    pub fn commit(&mut self, tx_id: u64) -> Result<(), String> {
        let Some(tx) = self.txs.get_mut(&tx_id) else {
            return Err(format!("XACT_E_NOTRANSACTION: {tx_id}"));
        };
        if tx.state != DtcTxState::Prepared && !tx.enlisted_resources.is_empty() {
            return Err("XACT_E_NOTPREPARED".to_string());
        }
        tx.state = DtcTxState::Committed;
        Ok(())
    }

    pub fn abort(&mut self, tx_id: u64) -> Result<(), String> {
        let Some(tx) = self.txs.get_mut(&tx_id) else {
            return Err(format!("XACT_E_NOTRANSACTION: {tx_id}"));
        };
        tx.state = DtcTxState::Aborted;
        Ok(())
    }

    pub fn state(&self, tx_id: u64) -> Option<DtcTxState> {
        self.txs.get(&tx_id).map(|t| t.state)
    }
}

#[derive(Debug, Clone)]
struct SealedCredential {
    account: String,
    secret_hash: u64,
}

#[derive(Debug, Clone)]
pub struct IsolatedLsaGuard {
    next_handle: u64,
    enclave_salt: u64,
    credentials: BTreeMap<u64, SealedCredential>,
}

impl Default for IsolatedLsaGuard {
    fn default() -> Self {
        Self::new()
    }
}

impl IsolatedLsaGuard {
    pub fn new() -> Self {
        Self {
            next_handle: 1,
            enclave_salt: 0x9E37_79B9_7F4A_7C15,
            credentials: BTreeMap::new(),
        }
    }

    pub fn seal_credential(&mut self, account: &str, secret_bytes: &[u8]) -> u64 {
        let handle = self.next_handle;
        self.next_handle += 1;
        let hash = fnv1a_keyed(self.enclave_salt, secret_bytes);
        self.credentials.insert(
            handle,
            SealedCredential {
                account: account.to_string(),
                secret_hash: hash,
            },
        );
        handle
    }

    pub fn verify_secret(&self, handle: u64, candidate_secret: &[u8]) -> bool {
        let Some(cred) = self.credentials.get(&handle) else {
            return false;
        };
        fnv1a_keyed(self.enclave_salt, candidate_secret) == cred.secret_hash
    }

    pub fn derive_challenge_token(&self, handle: u64, server_nonce: u64) -> Option<u64> {
        let cred = self.credentials.get(&handle)?;
        let mut buf = [0u8; 16];
        buf[..8].copy_from_slice(&cred.secret_hash.to_le_bytes());
        buf[8..].copy_from_slice(&server_nonce.to_le_bytes());
        Some(fnv1a_keyed(self.enclave_salt ^ 0xA5A5_5A5A_1234_5678, &buf))
    }

    pub fn account_for_handle(&self, handle: u64) -> Option<&str> {
        self.credentials.get(&handle).map(|c| c.account.as_str())
    }

    pub fn revoke_credential(&mut self, handle: u64) -> bool {
        self.credentials.remove(&handle).is_some()
    }
}

fn fnv1a_keyed(salt: u64, data: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325 ^ salt;
    for &b in data {
        h ^= u64::from(b);
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    h
}

#[derive(Debug, Clone, Default)]
pub struct MaintenanceStorageDaemons {
    pub cbs: CbsServicingDaemon,
    pub sppsvc: SoftwareProtectionDaemon,
    pub vds: VirtualDiskService,
    pub vssvc: VolumeShadowCopyDaemon,
    pub alg: ApplicationLayerGateway,
    pub msdtc: DistributedTransactionCoordinator,
    pub lsaiso: IsolatedLsaGuard,
}

impl MaintenanceStorageDaemons {
    pub fn new() -> Self {
        Self {
            cbs: CbsServicingDaemon::new(),
            sppsvc: SoftwareProtectionDaemon::new(),
            vds: VirtualDiskService::new(),
            vssvc: VolumeShadowCopyDaemon::new(),
            alg: ApplicationLayerGateway::new(),
            msdtc: DistributedTransactionCoordinator::new(),
            lsaiso: IsolatedLsaGuard::new(),
        }
    }
}
