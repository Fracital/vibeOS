//! `SearchIndexer.exe` - Windows Search Indexer.
//!
//! Maintains an inverted full-text index over VFS paths, an incremental crawl
//! queue, and an Advanced Query Syntax (AQS) engine supporting `kind:`, `ext:`,
//! `modified:`, and free-text queries.

use std::collections::{BTreeMap, BTreeSet, VecDeque};

/// Windows AQS `kind:` categories.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DocumentKind {
    Document,
    Picture,
    Music,
    Video,
    Program,
    Archive,
    Other,
}

impl DocumentKind {
    pub fn from_extension(ext: &str) -> Self {
        match ext.to_ascii_lowercase().as_str() {
            "txt" | "md" | "doc" | "docx" | "pdf" | "rtf" | "log" | "rs" | "ts" => Self::Document,
            "png" | "jpg" | "jpeg" | "bmp" | "gif" | "webp" => Self::Picture,
            "mp3" | "wav" | "flac" | "ogg" => Self::Music,
            "mp4" | "mkv" | "avi" | "mov" => Self::Video,
            "exe" | "dll" | "msi" | "bat" | "cmd" => Self::Program,
            "zip" | "7z" | "cab" | "tar" | "gz" => Self::Archive,
            _ => Self::Other,
        }
    }

    pub fn from_aqs(value: &str) -> Option<Self> {
        match value.to_ascii_lowercase().as_str() {
            "document" | "docs" => Some(Self::Document),
            "picture" | "pictures" | "image" => Some(Self::Picture),
            "music" | "audio" => Some(Self::Music),
            "video" | "videos" => Some(Self::Video),
            "program" | "programs" => Some(Self::Program),
            "archive" | "archives" => Some(Self::Archive),
            "other" => Some(Self::Other),
            _ => None,
        }
    }
}

/// Crawl queue operation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CrawlOp {
    Upsert {
        path: String,
        content: String,
        modified_epoch_s: u64,
        size_bytes: u64,
    },
    Delete {
        path: String,
    },
}

/// Indexed VFS document metadata.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IndexedDocument {
    pub path: String,
    pub ext: String,
    pub kind: DocumentKind,
    pub modified_epoch_s: u64,
    pub size_bytes: u64,
    pub tokens: BTreeSet<String>,
}

/// Comparison predicate for AQS `modified:` filters.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ModifiedPredicate {
    AtLeast(u64),
    AtMost(u64),
    Exact(u64),
    Range(u64, u64),
}

impl ModifiedPredicate {
    pub fn matches(self, ts: u64) -> bool {
        match self {
            Self::AtLeast(v) => ts >= v,
            Self::AtMost(v) => ts <= v,
            Self::Exact(v) => ts == v,
            Self::Range(lo, hi) => ts >= lo && ts <= hi,
        }
    }
}

/// Parsed AQS query.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AqsQuery {
    pub terms: Vec<String>,
    pub kind: Option<DocumentKind>,
    pub ext: Option<String>,
    pub modified: Option<ModifiedPredicate>,
}

/// Windows Search Indexer daemon (`SearchIndexer.exe`).
#[derive(Debug, Clone, Default)]
pub struct SearchIndexerDaemon {
    pub documents: BTreeMap<String, IndexedDocument>,
    pub inverted_index: BTreeMap<String, BTreeSet<String>>,
    pub crawl_queue: VecDeque<CrawlOp>,
    pub crawled_count: u64,
}

impl SearchIndexerDaemon {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn enqueue_upsert(
        &mut self,
        path: impl Into<String>,
        content: impl Into<String>,
        modified_epoch_s: u64,
        size_bytes: u64,
    ) {
        self.crawl_queue.push_back(CrawlOp::Upsert {
            path: path.into(),
            content: content.into(),
            modified_epoch_s,
            size_bytes,
        });
    }

    pub fn enqueue_delete(&mut self, path: impl Into<String>) {
        self.crawl_queue
            .push_back(CrawlOp::Delete { path: path.into() });
    }

    /// Processes up to `max_items` queued crawl items incrementally.
    pub fn process_crawl_batch(&mut self, max_items: usize) -> usize {
        let mut processed = 0;
        while processed < max_items {
            let Some(op) = self.crawl_queue.pop_front() else {
                break;
            };
            match op {
                CrawlOp::Upsert {
                    path,
                    content,
                    modified_epoch_s,
                    size_bytes,
                } => {
                    self.remove_document(&path);
                    let ext = extract_extension(&path);
                    let kind = DocumentKind::from_extension(&ext);
                    let mut tokens = tokenize(&path);
                    tokens.extend(tokenize(&content));
                    for tok in &tokens {
                        self.inverted_index
                            .entry(tok.clone())
                            .or_default()
                            .insert(path.clone());
                    }
                    self.documents.insert(
                        path.clone(),
                        IndexedDocument {
                            path,
                            ext,
                            kind,
                            modified_epoch_s,
                            size_bytes,
                            tokens,
                        },
                    );
                }
                CrawlOp::Delete { path } => {
                    self.remove_document(&path);
                }
            }
            self.crawled_count += 1;
            processed += 1;
        }
        processed
    }

    fn remove_document(&mut self, path: &str) {
        if let Some(old) = self.documents.remove(path) {
            for tok in old.tokens {
                if let Some(postings) = self.inverted_index.get_mut(&tok) {
                    postings.remove(path);
                    if postings.is_empty() {
                        self.inverted_index.remove(&tok);
                    }
                }
            }
        }
    }

    /// Parses an AQS query string with `kind:`, `ext:`, `modified:`, and free-text terms.
    pub fn parse_aqs(query: &str) -> AqsQuery {
        let mut parsed = AqsQuery::default();
        for raw in query.split_whitespace() {
            if let Some(val) = raw
                .strip_prefix("kind:")
                .or_else(|| raw.strip_prefix("KIND:"))
            {
                parsed.kind = DocumentKind::from_aqs(val);
            } else if let Some(val) = raw
                .strip_prefix("ext:")
                .or_else(|| raw.strip_prefix("EXT:"))
            {
                parsed.ext = Some(val.trim_start_matches('.').to_ascii_lowercase());
            } else if let Some(val) = raw
                .strip_prefix("modified:")
                .or_else(|| raw.strip_prefix("MODIFIED:"))
            {
                parsed.modified = parse_modified_predicate(val);
            } else {
                for tok in tokenize(raw) {
                    parsed.terms.push(tok);
                }
            }
        }
        parsed
    }

    /// Executes an AQS query against the inverted index.
    pub fn query(&self, aqs: &str) -> Vec<&IndexedDocument> {
        let parsed = Self::parse_aqs(aqs);
        let candidate_paths: BTreeSet<String> = if parsed.terms.is_empty() {
            self.documents.keys().cloned().collect()
        } else {
            let mut iter = parsed.terms.iter();
            let first = iter.next().expect("non-empty terms");
            let mut acc = self
                .inverted_index
                .get(first)
                .cloned()
                .unwrap_or_default();
            for term in iter {
                if let Some(set) = self.inverted_index.get(term) {
                    acc.retain(|p| set.contains(p));
                } else {
                    acc.clear();
                    break;
                }
            }
            acc
        };

        candidate_paths
            .iter()
            .filter_map(|p| self.documents.get(p))
            .filter(|doc| parsed.kind.map_or(true, |k| doc.kind == k))
            .filter(|doc| parsed.ext.as_ref().map_or(true, |e| &doc.ext == e))
            .filter(|doc| {
                parsed
                    .modified
                    .map_or(true, |pred| pred.matches(doc.modified_epoch_s))
            })
            .collect()
    }
}

fn extract_extension(path: &str) -> String {
    let file_name = path.rsplit(['\\', '/']).next().unwrap_or(path);
    match file_name.rsplit_once('.') {
        Some((_, ext)) => ext.to_ascii_lowercase(),
        None => String::new(),
    }
}

fn tokenize(text: &str) -> BTreeSet<String> {
    let mut set = BTreeSet::new();
    let mut cur = String::new();
    for ch in text.chars() {
        if ch.is_ascii_alphanumeric() {
            cur.push(ch.to_ascii_lowercase());
        } else if !cur.is_empty() {
            set.insert(std::mem::take(&mut cur));
        }
    }
    if !cur.is_empty() {
        set.insert(cur);
    }
    set
}

fn parse_modified_predicate(val: &str) -> Option<ModifiedPredicate> {
    if let Some((a, b)) = val.split_once("..") {
        let lo = a.parse::<u64>().ok()?;
        let hi = b.parse::<u64>().ok()?;
        return Some(ModifiedPredicate::Range(lo, hi));
    }
    if let Some(rest) = val.strip_prefix(">=") {
        return rest.parse::<u64>().ok().map(ModifiedPredicate::AtLeast);
    }
    if let Some(rest) = val.strip_prefix("<=") {
        return rest.parse::<u64>().ok().map(ModifiedPredicate::AtMost);
    }
    if let Some(rest) = val.strip_prefix('>') {
        return rest
            .parse::<u64>()
            .ok()
            .map(|v| ModifiedPredicate::AtLeast(v.saturating_add(1)));
    }
    if let Some(rest) = val.strip_prefix('<') {
        return rest
            .parse::<u64>()
            .ok()
            .map(|v| ModifiedPredicate::AtMost(v.saturating_sub(1)));
    }
    val.parse::<u64>().ok().map(ModifiedPredicate::Exact)
}
