//! Windows Search Indexer (`SearchIndexer.exe`).
//!
//! Sub-millisecond in-memory inverted trigram + prefix search engine that indexes
//! files, installed apps, Control Panel applets, Settings pages, and Start Menu
//! shortcuts with incremental `upsert`/`remove`, category filtering, exact-prefix
//! boost, trigram overlap scoring, and recency/usage ranking.

use std::collections::{BTreeSet, HashMap};

/// Logical result category shown in Windows Search / Start Menu.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum SearchCategory {
    Apps,
    Files,
    Settings,
    ControlPanel,
    StartMenu,
}

/// Document indexed by `SearchIndexer`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchDocument {
    pub id: String,
    pub title: String,
    pub subtitle: String,
    pub keywords: Vec<String>,
    pub category: SearchCategory,
    pub target: String,
    pub last_used_ms: u64,
    pub use_count: u32,
}

impl SearchDocument {
    pub fn new(
        id: impl Into<String>,
        title: impl Into<String>,
        category: SearchCategory,
        target: impl Into<String>,
    ) -> Self {
        Self {
            id: id.into(),
            title: title.into(),
            subtitle: String::new(),
            keywords: Vec::new(),
            category,
            target: target.into(),
            last_used_ms: 0,
            use_count: 0,
        }
    }

    pub fn with_subtitle(mut self, subtitle: impl Into<String>) -> Self {
        self.subtitle = subtitle.into();
        self
    }

    pub fn with_keywords<I, S>(mut self, keywords: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        self.keywords = keywords.into_iter().map(Into::into).collect();
        self
    }

    pub fn with_usage(mut self, use_count: u32, last_used_ms: u64) -> Self {
        self.use_count = use_count;
        self.last_used_ms = last_used_ms;
        self
    }
}

/// Ranked search result returned by `SearchIndexer::query`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchHit {
    pub id: String,
    pub title: String,
    pub subtitle: String,
    pub category: SearchCategory,
    pub target: String,
    pub score: u32,
}

#[derive(Debug, Clone)]
struct IndexedDoc {
    doc: SearchDocument,
    title_lower: String,
    subtitle_lower: String,
    keywords_lower: Vec<String>,
    trigrams: Vec<[u8; 3]>,
    prefix_bytes: Vec<u8>,
}

/// In-memory inverted trigram + prefix index (`SearchIndexer.exe`).
#[derive(Debug, Clone)]
pub struct SearchIndexer {
    docs: HashMap<u32, IndexedDoc>,
    id_to_doc: HashMap<String, u32>,
    trigram_postings: HashMap<[u8; 3], BTreeSet<u32>>,
    prefix_postings: HashMap<u8, BTreeSet<u32>>,
    next_doc_id: u32,
}

impl Default for SearchIndexer {
    fn default() -> Self {
        Self::new()
    }
}

impl SearchIndexer {
    pub fn new() -> Self {
        Self {
            docs: HashMap::new(),
            id_to_doc: HashMap::new(),
            trigram_postings: HashMap::new(),
            prefix_postings: HashMap::new(),
            next_doc_id: 1,
        }
    }

    /// Create an indexer pre-populated with standard Windows apps, Settings pages,
    /// Control Panel applets, and Start Menu shortcuts.
    pub fn with_default_windows_entries() -> Self {
        let mut idx = Self::new();
        let defaults = [
            SearchDocument::new("app:notepad", "Notepad", SearchCategory::Apps, r"C:\Windows\System32\notepad.exe")
                .with_subtitle("Text Editor")
                .with_keywords(["text", "editor", "txt"]),
            SearchDocument::new("app:cmd", "Command Prompt", SearchCategory::Apps, r"C:\Windows\System32\cmd.exe")
                .with_subtitle("Windows Command Processor")
                .with_keywords(["cmd", "terminal", "console", "shell"]),
            SearchDocument::new("app:calc", "Calculator", SearchCategory::Apps, r"C:\Windows\System32\calc.exe")
                .with_subtitle("Desktop App")
                .with_keywords(["math", "calc"]),
            SearchDocument::new("app:mspaint", "Paint", SearchCategory::Apps, r"C:\Windows\System32\mspaint.exe")
                .with_subtitle("Image Editor")
                .with_keywords(["draw", "bmp", "png", "image"]),
            SearchDocument::new("settings:display", "Display settings", SearchCategory::Settings, "ms-settings:display")
                .with_subtitle("Resolution, scale, Night light")
                .with_keywords(["monitor", "resolution", "brightness", "night light"]),
            SearchDocument::new("settings:network", "Network & internet", SearchCategory::Settings, "ms-settings:network")
                .with_subtitle("Wi-Fi, Ethernet, VPN, Proxy")
                .with_keywords(["wifi", "internet", "proxy", "vpn"]),
            SearchDocument::new("settings:apps", "Installed apps", SearchCategory::Settings, "ms-settings:appsfeatures")
                .with_subtitle("Uninstall and manage applications")
                .with_keywords(["uninstall", "programs", "features"]),
            SearchDocument::new("cpl:sysdm", "System Properties", SearchCategory::ControlPanel, "control.exe sysdm.cpl")
                .with_subtitle("Control Panel Applet")
                .with_keywords(["environment variables", "computer name", "hardware"]),
            SearchDocument::new("cpl:ncpa", "Network Connections", SearchCategory::ControlPanel, "control.exe ncpa.cpl")
                .with_subtitle("Control Panel Applet")
                .with_keywords(["adapter", "ethernet", "wifi", "ip"]),
            SearchDocument::new("cpl:appwiz", "Programs and Features", SearchCategory::ControlPanel, "control.exe appwiz.cpl")
                .with_subtitle("Control Panel Applet")
                .with_keywords(["uninstall", "modify", "programs"]),
            SearchDocument::new(
                "start:explorer",
                "File Explorer",
                SearchCategory::StartMenu,
                r"C:\Windows\explorer.exe",
            )
            .with_subtitle("Browse files and folders")
            .with_keywords(["files", "folders", "my computer"]),
        ];
        for doc in defaults {
            idx.upsert(doc);
        }
        idx
    }

    pub fn len(&self) -> usize {
        self.docs.len()
    }

    pub fn is_empty(&self) -> bool {
        self.docs.is_empty()
    }

    pub fn get(&self, id: &str) -> Option<&SearchDocument> {
        let doc_id = self.id_to_doc.get(id)?;
        self.docs.get(doc_id).map(|entry| &entry.doc)
    }

    /// Insert a new document or replace an existing document with the same `id`.
    pub fn upsert(&mut self, doc: SearchDocument) {
        if self.id_to_doc.contains_key(&doc.id) {
            self.remove(&doc.id);
        }

        let doc_id = self.next_doc_id;
        self.next_doc_id += 1;

        let title_lower = doc.title.to_ascii_lowercase();
        let subtitle_lower = doc.subtitle.to_ascii_lowercase();
        let keywords_lower: Vec<String> = doc
            .keywords
            .iter()
            .map(|k| k.to_ascii_lowercase())
            .collect();

        let mut trigram_set = BTreeSet::new();
        let mut prefix_set = BTreeSet::new();

        collect_trigrams(&title_lower, &mut trigram_set);
        collect_trigrams(&subtitle_lower, &mut trigram_set);
        collect_token_prefixes(&title_lower, &mut prefix_set);
        collect_token_prefixes(&subtitle_lower, &mut prefix_set);
        for kw in &keywords_lower {
            collect_trigrams(kw, &mut trigram_set);
            collect_token_prefixes(kw, &mut prefix_set);
        }

        let trigrams: Vec<[u8; 3]> = trigram_set.into_iter().collect();
        let prefix_bytes: Vec<u8> = prefix_set.into_iter().collect();

        for &tri in &trigrams {
            self.trigram_postings.entry(tri).or_default().insert(doc_id);
        }
        for &b in &prefix_bytes {
            self.prefix_postings.entry(b).or_default().insert(doc_id);
        }

        self.id_to_doc.insert(doc.id.clone(), doc_id);
        self.docs.insert(
            doc_id,
            IndexedDoc {
                doc,
                title_lower,
                subtitle_lower,
                keywords_lower,
                trigrams,
                prefix_bytes,
            },
        );
    }

    /// Remove a document by `id`, pruning all inverted index postings.
    pub fn remove(&mut self, id: &str) -> bool {
        let Some(doc_id) = self.id_to_doc.remove(id) else {
            return false;
        };
        if let Some(entry) = self.docs.remove(&doc_id) {
            for tri in &entry.trigrams {
                if let Some(set) = self.trigram_postings.get_mut(tri) {
                    set.remove(&doc_id);
                    if set.is_empty() {
                        self.trigram_postings.remove(tri);
                    }
                }
            }
            for b in &entry.prefix_bytes {
                if let Some(set) = self.prefix_postings.get_mut(b) {
                    set.remove(&doc_id);
                    if set.is_empty() {
                        self.prefix_postings.remove(b);
                    }
                }
            }
        }
        true
    }

    /// Increment usage count and update `last_used_ms` for a launched item.
    pub fn record_usage(&mut self, id: &str, now_ms: u64) -> bool {
        let Some(&doc_id) = self.id_to_doc.get(id) else {
            return false;
        };
        if let Some(entry) = self.docs.get_mut(&doc_id) {
            entry.doc.use_count = entry.doc.use_count.saturating_add(1);
            entry.doc.last_used_ms = now_ms;
            return true;
        }
        false
    }

    /// Instant ranked search across all categories.
    pub fn query(&self, text: &str, limit: usize) -> Vec<SearchHit> {
        self.query_filtered(text, &[], limit, 0)
    }

    /// Instant ranked search with optional category filter and reference timestamp
    /// `now_ms` for recency decay boosting.
    pub fn query_filtered(
        &self,
        text: &str,
        categories: &[SearchCategory],
        limit: usize,
        now_ms: u64,
    ) -> Vec<SearchHit> {
        if limit == 0 {
            return Vec::new();
        }
        let q = text.trim().to_ascii_lowercase();
        if q.is_empty() {
            return Vec::new();
        }

        let mut query_trigrams = BTreeSet::new();
        collect_trigrams(&q, &mut query_trigrams);

        let mut candidates: HashMap<u32, u32> = HashMap::new();
        if !query_trigrams.is_empty() {
            for tri in &query_trigrams {
                if let Some(postings) = self.trigram_postings.get(tri) {
                    for &doc_id in postings {
                        *candidates.entry(doc_id).or_insert(0) += 1;
                    }
                }
            }
        }

        // Always include prefix bucket matches for the first byte of the query
        // so 1-2 character queries and exact prefixes resolve instantaneously.
        if let Some(&first_byte) = q.as_bytes().first() {
            if let Some(postings) = self.prefix_postings.get(&first_byte) {
                for &doc_id in postings {
                    candidates.entry(doc_id).or_insert(0);
                }
            }
        }

        let total_query_trigrams = query_trigrams.len().max(1) as u32;
        let mut hits: Vec<SearchHit> = Vec::new();

        for (doc_id, tri_hits) in candidates {
            let Some(entry) = self.docs.get(&doc_id) else {
                continue;
            };
            if !categories.is_empty() && !categories.contains(&entry.doc.category) {
                continue;
            }

            let score = score_document(entry, &q, tri_hits, total_query_trigrams, now_ms);
            if score == 0 {
                continue;
            }

            hits.push(SearchHit {
                id: entry.doc.id.clone(),
                title: entry.doc.title.clone(),
                subtitle: entry.doc.subtitle.clone(),
                category: entry.doc.category,
                target: entry.doc.target.clone(),
                score,
            });
        }

        hits.sort_by(|a, b| {
            b.score
                .cmp(&a.score)
                .then_with(|| a.title.len().cmp(&b.title.len()))
                .then_with(|| a.title.cmp(&b.title))
                .then_with(|| a.id.cmp(&b.id))
        });
        hits.truncate(limit);
        hits
    }
}

fn collect_trigrams(text: &str, out: &mut BTreeSet<[u8; 3]>) {
    let bytes = text.as_bytes();
    if bytes.len() < 3 {
        return;
    }
    for win in bytes.windows(3) {
        out.insert([win[0], win[1], win[2]]);
    }
}

fn collect_token_prefixes(text: &str, out: &mut BTreeSet<u8>) {
    for tok in text.split(|c: char| !c.is_ascii_alphanumeric()) {
        if let Some(&b) = tok.as_bytes().first() {
            out.insert(b);
        }
    }
}

fn has_word_prefix(haystack: &str, needle: &str) -> bool {
    haystack
        .split(|c: char| !c.is_ascii_alphanumeric())
        .any(|tok| tok.starts_with(needle))
}

fn score_document(
    entry: &IndexedDoc,
    q: &str,
    tri_hits: u32,
    total_query_trigrams: u32,
    now_ms: u64,
) -> u32 {
    let mut text_score: u32 = 0;

    if entry.title_lower == q {
        text_score += 1_000;
    } else if entry.title_lower.starts_with(q) {
        text_score += 500;
    } else if has_word_prefix(&entry.title_lower, q) {
        text_score += 320;
    } else if entry.title_lower.contains(q) {
        text_score += 180;
    }

    for kw in &entry.keywords_lower {
        if kw == q {
            text_score += 260;
            break;
        } else if kw.starts_with(q) {
            text_score += 160;
            break;
        } else if kw.contains(q) {
            text_score += 80;
            break;
        }
    }

    if entry.subtitle_lower.starts_with(q) {
        text_score += 100;
    } else if entry.subtitle_lower.contains(q) {
        text_score += 50;
    }

    if tri_hits > 0 {
        let overlap_score = (tri_hits.saturating_mul(200)) / total_query_trigrams;
        text_score += overlap_score;
    }

    // Do not return documents that have zero textual or trigram relevance.
    if text_score == 0 {
        return 0;
    }

    // Usage boost (capped so it breaks ties without drowning exact matches).
    let usage_boost = entry.doc.use_count.saturating_mul(15).min(150);

    // Recency boost when a reference timestamp is supplied.
    let recency_boost = if now_ms > 0 && entry.doc.last_used_ms > 0 && now_ms >= entry.doc.last_used_ms {
        let age_ms = now_ms - entry.doc.last_used_ms;
        if age_ms <= 3_600_000 {
            100
        } else if age_ms <= 86_400_000 {
            50
        } else if age_ms <= 7 * 86_400_000 {
            20
        } else {
            5
        }
    } else {
        0
    };

    text_score + usage_boost + recency_boost
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trigram_and_prefix_ranking() {
        let mut idx = SearchIndexer::with_default_windows_entries();
        idx.upsert(
            SearchDocument::new(
                "file:notes",
                "notepad_notes.txt",
                SearchCategory::Files,
                r"C:\Users\vida\Documents\notepad_notes.txt",
            )
            .with_subtitle(r"C:\Users\vida\Documents"),
        );

        // Exact title match beats prefix match on a longer filename.
        let hits = idx.query("notepad", 5);
        assert!(hits.len() >= 2);
        assert_eq!(hits[0].id, "app:notepad");
        assert_eq!(hits[1].id, "file:notes");
        assert!(hits[0].score > hits[1].score);

        // Short 2-char prefix query works via prefix buckets.
        let short = idx.query("cm", 5);
        assert!(short.iter().any(|h| h.id == "app:cmd"));

        // Fuzzy trigram match with a typo ("notepd" shares "not", "ote", "tep").
        let fuzzy = idx.query("notepd", 5);
        assert!(!fuzzy.is_empty());
        assert_eq!(fuzzy[0].id, "app:notepad");
    }

    #[test]
    fn category_filtering_and_usage_recency_boost() {
        let mut idx = SearchIndexer::new();
        idx.upsert(SearchDocument::new(
            "app:alpha",
            "Network Tool",
            SearchCategory::Apps,
            "nettool.exe",
        ));
        idx.upsert(SearchDocument::new(
            "app:beta",
            "Network Tool",
            SearchCategory::Apps,
            "nettool2.exe",
        ));
        idx.upsert(SearchDocument::new(
            "settings:net",
            "Network Settings",
            SearchCategory::Settings,
            "ms-settings:network",
        ));

        // Record usage on app:beta so it outranks app:alpha.
        assert!(idx.record_usage("app:beta", 10_000));
        let hits = idx.query_filtered("network", &[SearchCategory::Apps], 5, 11_000);
        assert_eq!(hits.len(), 2);
        assert_eq!(hits[0].id, "app:beta");
        assert_eq!(hits[1].id, "app:alpha");

        // Filter to Settings only.
        let settings_hits = idx.query_filtered("network", &[SearchCategory::Settings], 5, 11_000);
        assert_eq!(settings_hits.len(), 1);
        assert_eq!(settings_hits[0].id, "settings:net");
    }

    #[test]
    fn incremental_upsert_and_remove() {
        let mut idx = SearchIndexer::new();
        idx.upsert(SearchDocument::new(
            "file:1",
            "Quarterly Report",
            SearchCategory::Files,
            r"C:\report.docx",
        ));
        assert_eq!(idx.query("quarterly", 5).len(), 1);

        // Upsert with same id replaces title and cleans old trigrams.
        idx.upsert(SearchDocument::new(
            "file:1",
            "Annual Budget",
            SearchCategory::Files,
            r"C:\budget.xlsx",
        ));
        assert!(idx.query("quarterly", 5).is_empty());
        assert_eq!(idx.query("budget", 5).len(), 1);

        assert!(idx.remove("file:1"));
        assert!(!idx.remove("file:1"));
        assert!(idx.is_empty());
        assert!(idx.query("budget", 5).is_empty());
    }
}
