//! `perfmon.exe`: Windows Performance Monitor.
//!
//! Parses Windows PDH counter paths (e.g. `\Processor(_Total)\% Processor Time`,
//! `\Memory\Available MBytes`, `\PhysicalDisk(_Total)\% Disk Time`), maintains
//! bounded rolling sample rings with summary statistics, and manages Data
//! Collector Sets with CSV export.

use std::collections::{BTreeMap, VecDeque};

/// Parsed components of a Windows performance counter path.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CounterPath {
    pub machine: Option<String>,
    pub object: String,
    pub instance: Option<String>,
    pub counter: String,
}

impl CounterPath {
    /// Parses paths of the form `\Object(Instance)\Counter` or `\\Machine\Object\Counter`.
    pub fn parse(raw: &str) -> Result<Self, String> {
        let trimmed = raw.trim();
        let (machine, rest) = if let Some(after_unc) = trimmed.strip_prefix("\\\\") {
            let Some(slash) = after_unc.find('\\') else {
                return Err(format!("Missing object in counter path: {}", raw));
            };
            (Some(after_unc[..slash].to_string()), &after_unc[slash + 1..])
        } else if let Some(after_slash) = trimmed.strip_prefix('\\') {
            (None, after_slash)
        } else {
            return Err(format!("Counter path must start with '\\': {}", raw));
        };

        let Some(sep) = rest.find('\\') else {
            return Err(format!("Missing counter name in path: {}", raw));
        };
        let obj_part = &rest[..sep];
        let counter_part = rest[sep + 1..].trim();
        if obj_part.is_empty() || counter_part.is_empty() {
            return Err(format!("Incomplete counter path: {}", raw));
        }

        let (object, instance) = if let (Some(lp), Some(rp)) = (obj_part.find('('), obj_part.rfind(')')) {
            if rp > lp {
                (
                    obj_part[..lp].to_string(),
                    Some(obj_part[lp + 1..rp].to_string()),
                )
            } else {
                (obj_part.to_string(), None)
            }
        } else {
            (obj_part.to_string(), None)
        };

        Ok(Self {
            machine,
            object,
            instance,
            counter: counter_part.to_string(),
        })
    }

    pub fn canonical(&self) -> String {
        let prefix = match &self.machine {
            Some(m) => format!("\\\\{}\\", m),
            None => "\\".to_string(),
        };
        match &self.instance {
            Some(inst) => format!("{}{}({})\\{}", prefix, self.object, inst, self.counter),
            None => format!("{}{}\\{}", prefix, self.object, self.counter),
        }
    }
}

/// Summary statistics over a counter's rolling ring buffer.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CounterStats {
    pub last: f64,
    pub min: f64,
    pub max: f64,
    pub average: f64,
    pub count: usize,
}

/// A live performance counter backed by a fixed-capacity rolling sample ring.
#[derive(Debug, Clone)]
pub struct PerfCounter {
    pub path: CounterPath,
    pub capacity: usize,
    samples: VecDeque<(u64, f64)>,
}

impl PerfCounter {
    pub fn new(path: CounterPath, capacity: usize) -> Self {
        Self {
            path,
            capacity: capacity.max(1),
            samples: VecDeque::with_capacity(capacity.max(1)),
        }
    }

    pub fn push_sample(&mut self, tick: u64, value: f64) {
        if self.samples.len() >= self.capacity {
            self.samples.pop_front();
        }
        self.samples.push_back((tick, value));
    }

    pub fn samples(&self) -> &VecDeque<(u64, f64)> {
        &self.samples
    }

    pub fn stats(&self) -> Option<CounterStats> {
        if self.samples.is_empty() {
            return None;
        }
        let mut min = f64::INFINITY;
        let mut max = f64::NEG_INFINITY;
        let mut sum = 0.0f64;
        for &(_, v) in &self.samples {
            if v < min {
                min = v;
            }
            if v > max {
                max = v;
            }
            sum += v;
        }
        let last = self.samples.back().map(|&(_, v)| v).unwrap_or(0.0);
        Some(CounterStats {
            last,
            min,
            max,
            average: sum / (self.samples.len() as f64),
            count: self.samples.len(),
        })
    }
}

/// Lifecycle state of a Data Collector Set.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CollectorStatus {
    Stopped,
    Running,
}

/// A PerfMon Data Collector Set.
#[derive(Debug, Clone)]
pub struct DataCollectorSet {
    pub name: String,
    pub status: CollectorStatus,
    pub sample_interval_secs: u32,
    pub counter_paths: Vec<String>,
    pub recorded_rows: Vec<(u64, Vec<f64>)>,
}

/// `perfmon.exe` application state.
#[derive(Debug, Clone)]
pub struct PerfMonApp {
    pub counters: BTreeMap<String, PerfCounter>,
    pub collector_sets: BTreeMap<String, DataCollectorSet>,
    pub ring_capacity: usize,
    tick: u64,
}

impl Default for PerfMonApp {
    fn default() -> Self {
        Self::new(60)
    }
}

impl PerfMonApp {
    pub fn new(ring_capacity: usize) -> Self {
        let mut app = Self {
            counters: BTreeMap::new(),
            collector_sets: BTreeMap::new(),
            ring_capacity: ring_capacity.max(1),
            tick: 0,
        };
        let _ = app.add_counter(r"\Processor(_Total)\% Processor Time");
        let _ = app.add_counter(r"\Memory\Available MBytes");
        let _ = app.add_counter(r"\PhysicalDisk(_Total)\% Disk Time");
        app.create_collector_set(
            "System Performance",
            1,
            vec![
                r"\Processor(_Total)\% Processor Time".to_string(),
                r"\Memory\Available MBytes".to_string(),
                r"\PhysicalDisk(_Total)\% Disk Time".to_string(),
            ],
        );
        app
    }

    pub fn add_counter(&mut self, raw_path: &str) -> Result<String, String> {
        let parsed = CounterPath::parse(raw_path)?;
        let canonical = parsed.canonical();
        self.counters
            .entry(canonical.clone())
            .or_insert_with(|| PerfCounter::new(parsed, self.ring_capacity));
        Ok(canonical)
    }

    pub fn record_sample(&mut self, raw_path: &str, value: f64) -> Result<(), String> {
        let parsed = CounterPath::parse(raw_path)?;
        let canonical = parsed.canonical();
        self.tick += 1;
        let t = self.tick;
        let counter = self
            .counters
            .entry(canonical)
            .or_insert_with(|| PerfCounter::new(parsed, self.ring_capacity));
        counter.push_sample(t, value);
        Ok(())
    }

    pub fn counter_stats(&self, raw_path: &str) -> Option<CounterStats> {
        let parsed = CounterPath::parse(raw_path).ok()?;
        let canonical = parsed.canonical();
        self.counters.get(&canonical)?.stats()
    }

    pub fn create_collector_set(
        &mut self,
        name: &str,
        sample_interval_secs: u32,
        counter_paths: Vec<String>,
    ) {
        self.collector_sets.insert(
            name.to_string(),
            DataCollectorSet {
                name: name.to_string(),
                status: CollectorStatus::Stopped,
                sample_interval_secs: sample_interval_secs.max(1),
                counter_paths,
                recorded_rows: Vec::new(),
            },
        );
    }

    pub fn start_collector_set(&mut self, name: &str) -> bool {
        if let Some(dcs) = self.collector_sets.get_mut(name) {
            dcs.status = CollectorStatus::Running;
            true
        } else {
            false
        }
    }

    pub fn stop_collector_set(&mut self, name: &str) -> bool {
        if let Some(dcs) = self.collector_sets.get_mut(name) {
            dcs.status = CollectorStatus::Stopped;
            true
        } else {
            false
        }
    }

    /// Captures a snapshot row for every running Data Collector Set using latest counter values.
    pub fn poll_collector_sets(&mut self) {
        self.tick += 1;
        let t = self.tick;
        for dcs in self.collector_sets.values_mut() {
            if dcs.status != CollectorStatus::Running {
                continue;
            }
            let row: Vec<f64> = dcs
                .counter_paths
                .iter()
                .map(|p| {
                    CounterPath::parse(p)
                        .ok()
                        .and_then(|cp| self.counters.get(&cp.canonical()))
                        .and_then(|c| c.stats())
                        .map(|s| s.last)
                        .unwrap_or(0.0)
                })
                .collect();
            dcs.recorded_rows.push((t, row));
        }
    }

    /// Exports a Data Collector Set's recorded samples to CSV.
    pub fn export_collector_csv(&self, name: &str) -> Option<String> {
        let dcs = self.collector_sets.get(name)?;
        let mut out = String::from("Tick");
        for path in &dcs.counter_paths {
            out.push(',');
            out.push('"');
            out.push_str(path);
            out.push('"');
        }
        out.push('\n');
        for (tick, values) in &dcs.recorded_rows {
            out.push_str(&tick.to_string());
            for v in values {
                out.push_str(&format!(",{:.2}", v));
            }
            out.push('\n');
        }
        Some(out)
    }
}
