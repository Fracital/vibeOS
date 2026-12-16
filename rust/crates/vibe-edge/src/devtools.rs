//! Complete F12 Edge DevTools protocol state machine (Elements, Console, Network,
//! Sources/Breakpoints, Performance, Emulation) designed to execute JS/WASM
//! evaluations cleanly against vibeOS `js2wasm` or browser JS runtimes.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::util::Guid;

/// Active F12 DevTools panel tab.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
pub enum DevToolsPanel {
    #[default]
    Elements,
    Console,
    Network,
    Sources,
    Performance,
    Emulation,
}

// =============================================================================
// Elements Panel (DOM tree & CSS inspector)
// =============================================================================

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DomNode {
    pub id: u64,
    pub tag_name: String,
    pub attributes: BTreeMap<String, String>,
    pub text_content: Option<String>,
    pub inline_styles: BTreeMap<String, String>,
    pub children: Vec<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CssRule {
    pub selector: String,
    pub declarations: BTreeMap<String, String>,
    pub source_url: String,
    pub line: u32,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ElementsInspector {
    pub root_id: Option<u64>,
    pub selected_node_id: Option<u64>,
    pub nodes: BTreeMap<u64, DomNode>,
    pub stylesheets: Vec<CssRule>,
    next_node_id: u64,
}

impl ElementsInspector {
    pub fn add_node(
        &mut self,
        parent_id: Option<u64>,
        tag_name: impl Into<String>,
        text_content: Option<String>,
    ) -> u64 {
        self.next_node_id += 1;
        let id = self.next_node_id;
        let node = DomNode {
            id,
            tag_name: tag_name.into(),
            attributes: BTreeMap::new(),
            text_content,
            inline_styles: BTreeMap::new(),
            children: Vec::new(),
        };
        self.nodes.insert(id, node);
        if let Some(pid) = parent_id {
            if let Some(parent) = self.nodes.get_mut(&pid) {
                parent.children.push(id);
            }
        } else if self.root_id.is_none() {
            self.root_id = Some(id);
        }
        id
    }

    pub fn set_attribute(&mut self, node_id: u64, name: &str, value: &str) -> bool {
        let Some(node) = self.nodes.get_mut(&node_id) else {
            return false;
        };
        node.attributes.insert(name.to_string(), value.to_string());
        true
    }

    pub fn edit_inline_style(&mut self, node_id: u64, property: &str, value: &str) -> bool {
        let Some(node) = self.nodes.get_mut(&node_id) else {
            return false;
        };
        if value.trim().is_empty() {
            node.inline_styles.remove(property);
        } else {
            node.inline_styles
                .insert(property.to_string(), value.to_string());
        }
        true
    }

    /// Computes matched CSS declarations + inline style overrides for `node_id`.
    pub fn computed_styles(&self, node_id: u64) -> BTreeMap<String, String> {
        let mut out = BTreeMap::new();
        let Some(node) = self.nodes.get(&node_id) else {
            return out;
        };
        for rule in &self.stylesheets {
            if selector_matches_node(&rule.selector, node) {
                for (k, v) in &rule.declarations {
                    out.insert(k.clone(), v.clone());
                }
            }
        }
        for (k, v) in &node.inline_styles {
            out.insert(k.clone(), v.clone());
        }
        out
    }

    /// Simple selector query (`#id`, `.class`, `tag`) across the live DOM tree.
    pub fn query_selector_all(&self, selector: &str) -> Vec<u64> {
        self.nodes
            .values()
            .filter(|n| selector_matches_node(selector, n))
            .map(|n| n.id)
            .collect()
    }
}

fn selector_matches_node(selector: &str, node: &DomNode) -> bool {
    let s = selector.trim();
    if s == "*" {
        return true;
    }
    if let Some(id) = s.strip_prefix('#') {
        return node.attributes.get("id").is_some_and(|v| v == id);
    }
    if let Some(cls) = s.strip_prefix('.') {
        return node
            .attributes
            .get("class")
            .is_some_and(|v| v.split_whitespace().any(|c| c == cls));
    }
    node.tag_name.eq_ignore_ascii_case(s)
}

// =============================================================================
// Console Panel & js2wasm / JS Runtime Bridge
// =============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum ConsoleLevel {
    Log,
    Info,
    Warn,
    Error,
    Debug,
    Dir,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ConsoleEntry {
    pub id: u64,
    pub level: ConsoleLevel,
    pub text: String,
    pub source: String,
    pub timestamp_ms: i64,
    pub is_eval_result: bool,
}

/// Evaluation result returned by a `JsRuntimeBridge` (e.g. `js2wasm` or browser JS).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct JsEvalResult {
    pub ok: bool,
    pub value_json: String,
    pub type_name: String,
    pub exception: Option<String>,
    pub wasm_compiled: bool,
}

/// Pluggable execution bridge connecting Edge DevTools Console/Sources to `js2wasm`
/// or a host JavaScript engine.
pub trait JsRuntimeBridge: Send + Sync {
    fn eval_expression(&mut self, expression: &str, frame_id: Option<&str>) -> JsEvalResult;
}

/// Deterministic built-in evaluator for tests and headless mode when no external
/// `js2wasm` isolate is attached.
#[derive(Debug, Default)]
pub struct BuiltinJsBridge {
    pub globals: BTreeMap<String, String>,
}

impl JsRuntimeBridge for BuiltinJsBridge {
    fn eval_expression(&mut self, expression: &str, _frame_id: Option<&str>) -> JsEvalResult {
        let trimmed = expression.trim();
        if trimmed.is_empty() {
            return JsEvalResult {
                ok: true,
                value_json: "undefined".to_string(),
                type_name: "undefined".to_string(),
                exception: None,
                wasm_compiled: false,
            };
        }
        if let Some(val) = self.globals.get(trimmed) {
            return JsEvalResult {
                ok: true,
                value_json: val.clone(),
                type_name: "string".to_string(),
                exception: None,
                wasm_compiled: true,
            };
        }
        if let Some((lhs, rhs)) = trimmed.split_once('+')
            && let (Ok(a), Ok(b)) = (lhs.trim().parse::<i64>(), rhs.trim().parse::<i64>())
        {
            return JsEvalResult {
                ok: true,
                value_json: (a + b).to_string(),
                type_name: "number".to_string(),
                exception: None,
                wasm_compiled: true,
            };
        }
        if let Ok(n) = trimmed.parse::<f64>() {
            return JsEvalResult {
                ok: true,
                value_json: n.to_string(),
                type_name: "number".to_string(),
                exception: None,
                wasm_compiled: true,
            };
        }
        if trimmed == "throw new Error()" || trimmed.starts_with("throw ") {
            return JsEvalResult {
                ok: false,
                value_json: "undefined".to_string(),
                type_name: "error".to_string(),
                exception: Some(format!("Uncaught {trimmed}")),
                wasm_compiled: true,
            };
        }
        JsEvalResult {
            ok: true,
            value_json: serde_json::to_string(trimmed).unwrap_or_else(|_| "\"\"".to_string()),
            type_name: "string".to_string(),
            exception: None,
            wasm_compiled: true,
        }
    }
}

// =============================================================================
// Network Panel (Waterfall & Timing)
// =============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
pub struct NetworkTiming {
    pub dns_ms: u32,
    pub connect_ms: u32,
    pub tls_ms: u32,
    pub ttfb_ms: u32,
    pub download_ms: u32,
}

impl NetworkTiming {
    pub fn total_ms(self) -> u32 {
        self.dns_ms
            .saturating_add(self.connect_ms)
            .saturating_add(self.tls_ms)
            .saturating_add(self.ttfb_ms)
            .saturating_add(self.download_ms)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NetworkRecord {
    pub id: String,
    pub method: String,
    pub url: String,
    pub resource_type: String,
    pub status: u16,
    pub response_bytes: u64,
    pub request_headers: BTreeMap<String, String>,
    pub response_headers: BTreeMap<String, String>,
    pub timing: NetworkTiming,
    pub started_at_ms: i64,
    #[serde(rename = "proxied")]
    pub proxied_via_stomp: bool,
}

// =============================================================================
// Sources Panel (Scripts & Breakpoints)
// =============================================================================

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScriptSource {
    pub id: String,
    pub url: String,
    pub source_text: String,
    pub is_wasm: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Breakpoint {
    pub id: String,
    pub url: String,
    pub line: u32,
    pub column: u32,
    pub condition: Option<String>,
    pub enabled: bool,
    pub hit_count: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CallFrame {
    pub frame_id: String,
    pub function_name: String,
    pub url: String,
    pub line: u32,
    pub column: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
pub enum DebuggerState {
    #[default]
    Running,
    Paused,
}

// =============================================================================
// Performance Panel (Timeline & Frame Samples)
// =============================================================================

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PerfMarker {
    pub name: String,
    pub category: String,
    pub start_ms: f64,
    pub duration_ms: f64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PerformanceTimeline {
    pub recording: bool,
    pub markers: Vec<PerfMarker>,
    pub frame_times_ms: Vec<f64>,
}

impl PerformanceTimeline {
    pub fn start(&mut self) {
        self.recording = true;
        self.markers.clear();
        self.frame_times_ms.clear();
    }

    pub fn stop(&mut self) {
        self.recording = false;
    }

    pub fn record_marker(
        &mut self,
        name: impl Into<String>,
        category: impl Into<String>,
        start_ms: f64,
        duration_ms: f64,
    ) {
        if self.recording {
            self.markers.push(PerfMarker {
                name: name.into(),
                category: category.into(),
                start_ms,
                duration_ms,
            });
        }
    }

    pub fn average_fps(&self) -> f64 {
        if self.frame_times_ms.is_empty() {
            return 0.0;
        }
        let sum: f64 = self.frame_times_ms.iter().sum();
        if sum <= 0.0 {
            return 0.0;
        }
        (self.frame_times_ms.len() as f64) * 1000.0 / sum
    }
}

// =============================================================================
// Emulation Panel (Device, UA, Color Scheme, Offline)
// =============================================================================

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EmulationState {
    pub viewport_width: u32,
    pub viewport_height: u32,
    pub device_pixel_ratio: f32,
    pub user_agent_override: Option<String>,
    pub touch_enabled: bool,
    pub offline: bool,
    pub prefers_color_scheme: Option<String>,
    pub geolocation_lat_lon: Option<(f64, f64)>,
}

impl Default for EmulationState {
    fn default() -> Self {
        Self {
            viewport_width: 1280,
            viewport_height: 800,
            device_pixel_ratio: 1.0,
            user_agent_override: None,
            touch_enabled: false,
            offline: false,
            prefers_color_scheme: None,
            geolocation_lat_lon: None,
        }
    }
}

// =============================================================================
// Top-Level EdgeDevTools Session + JSON-RPC 2.0 Dispatcher
// =============================================================================

pub struct EdgeDevTools {
    pub is_open: bool,
    pub active_panel: DevToolsPanel,
    pub elements: ElementsInspector,
    pub console_entries: Vec<ConsoleEntry>,
    pub console_history: Vec<String>,
    pub network_records: Vec<NetworkRecord>,
    pub preserve_network_log: bool,
    pub scripts: Vec<ScriptSource>,
    pub breakpoints: Vec<Breakpoint>,
    pub call_stack: Vec<CallFrame>,
    pub debugger_state: DebuggerState,
    pub performance: PerformanceTimeline,
    pub emulation: EmulationState,
    next_console_id: u64,
}

impl Default for EdgeDevTools {
    fn default() -> Self {
        Self::new()
    }
}

impl EdgeDevTools {
    pub fn new() -> Self {
        Self {
            is_open: false,
            active_panel: DevToolsPanel::Elements,
            elements: ElementsInspector::default(),
            console_entries: Vec::new(),
            console_history: Vec::new(),
            network_records: Vec::new(),
            preserve_network_log: false,
            scripts: Vec::new(),
            breakpoints: Vec::new(),
            call_stack: Vec::new(),
            debugger_state: DebuggerState::Running,
            performance: PerformanceTimeline::default(),
            emulation: EmulationState::default(),
            next_console_id: 0,
        }
    }

    pub fn toggle_open(&mut self) -> bool {
        self.is_open = !self.is_open;
        self.is_open
    }

    pub fn select_panel(&mut self, panel: DevToolsPanel) {
        self.active_panel = panel;
    }

    pub fn log_console(
        &mut self,
        level: ConsoleLevel,
        text: impl Into<String>,
        source: impl Into<String>,
        timestamp_ms: i64,
    ) -> u64 {
        self.next_console_id += 1;
        let id = self.next_console_id;
        self.console_entries.push(ConsoleEntry {
            id,
            level,
            text: text.into(),
            source: source.into(),
            timestamp_ms,
            is_eval_result: false,
        });
        id
    }

    /// Evaluates a Console REPL expression through `runtime` (e.g. `js2wasm`).
    pub fn eval_console(
        &mut self,
        runtime: &mut dyn JsRuntimeBridge,
        expression: &str,
        timestamp_ms: i64,
    ) -> JsEvalResult {
        self.console_history.push(expression.to_string());
        let top_frame = self.call_stack.first().map(|f| f.frame_id.as_str());
        let result = runtime.eval_expression(expression, top_frame);
        self.next_console_id += 1;
        let level = if result.ok {
            ConsoleLevel::Log
        } else {
            ConsoleLevel::Error
        };
        let text = result
            .exception
            .clone()
            .unwrap_or_else(|| result.value_json.clone());
        self.console_entries.push(ConsoleEntry {
            id: self.next_console_id,
            level,
            text,
            source: "console-repl".to_string(),
            timestamp_ms,
            is_eval_result: true,
        });
        result
    }

    pub fn clear_console(&mut self) {
        self.console_entries.clear();
    }

    pub fn record_network(&mut self, record: NetworkRecord) {
        self.network_records.push(record);
    }

    pub fn on_navigation_started(&mut self) {
        if !self.preserve_network_log {
            self.network_records.clear();
        }
    }

    pub fn set_breakpoint(
        &mut self,
        url: impl Into<String>,
        line: u32,
        column: u32,
        condition: Option<String>,
    ) -> Breakpoint {
        let bp = Breakpoint {
            id: Guid::new_v4().to_hyphenated(),
            url: url.into(),
            line,
            column,
            condition,
            enabled: true,
            hit_count: 0,
        };
        self.breakpoints.push(bp.clone());
        bp
    }

    pub fn remove_breakpoint(&mut self, id: &str) -> bool {
        let before = self.breakpoints.len();
        self.breakpoints.retain(|b| b.id != id);
        self.breakpoints.len() < before
    }

    pub fn pause_on_frame(&mut self, frame: CallFrame) {
        self.debugger_state = DebuggerState::Paused;
        self.call_stack.insert(0, frame);
    }

    pub fn resume_debugger(&mut self) {
        self.debugger_state = DebuggerState::Running;
        self.call_stack.clear();
    }

    /// Dispatches a Chrome/Edge DevTools JSON-RPC 2.0 command (`Runtime.evaluate`,
    /// `DOM.querySelectorAll`, `Debugger.setBreakpointByUrl`, `Debugger.resume`,
    /// `Network.clear`, `Emulation.setDeviceMetricsOverride`, `Performance.start/stop`).
    pub fn dispatch_command(
        &mut self,
        method: &str,
        params: &Value,
        runtime: &mut dyn JsRuntimeBridge,
        timestamp_ms: i64,
    ) -> Result<Value, String> {
        match method {
            "Runtime.evaluate" => {
                let expr = params
                    .get("expression")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let res = self.eval_console(runtime, expr, timestamp_ms);
                serde_json::to_value(res).map_err(|e| e.to_string())
            }
            "DOM.querySelectorAll" => {
                let selector = params
                    .get("selector")
                    .and_then(Value::as_str)
                    .unwrap_or("*");
                let ids = self.elements.query_selector_all(selector);
                Ok(json!({ "nodeIds": ids }))
            }
            "Debugger.setBreakpointByUrl" => {
                let url = params.get("url").and_then(Value::as_str).unwrap_or("");
                let line = params
                    .get("lineNumber")
                    .and_then(Value::as_u64)
                    .unwrap_or(1) as u32;
                let col = params
                    .get("columnNumber")
                    .and_then(Value::as_u64)
                    .unwrap_or(0) as u32;
                let cond = params
                    .get("condition")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let bp = self.set_breakpoint(url, line, col, cond);
                serde_json::to_value(bp).map_err(|e| e.to_string())
            }
            "Debugger.resume" => {
                self.resume_debugger();
                Ok(json!({ "state": "Running" }))
            }
            "Network.clear" => {
                self.network_records.clear();
                Ok(json!({ "cleared": true }))
            }
            "Emulation.setDeviceMetricsOverride" => {
                if let Some(w) = params.get("width").and_then(Value::as_u64) {
                    self.emulation.viewport_width = w as u32;
                }
                if let Some(h) = params.get("height").and_then(Value::as_u64) {
                    self.emulation.viewport_height = h as u32;
                }
                if let Some(dpr) = params.get("deviceScaleFactor").and_then(Value::as_f64) {
                    self.emulation.device_pixel_ratio = dpr as f32;
                }
                Ok(json!({
                    "width": self.emulation.viewport_width,
                    "height": self.emulation.viewport_height,
                    "deviceScaleFactor": self.emulation.device_pixel_ratio
                }))
            }
            "Performance.start" => {
                self.performance.start();
                Ok(json!({ "recording": true }))
            }
            "Performance.stop" => {
                self.performance.stop();
                Ok(json!({
                    "recording": false,
                    "markerCount": self.performance.markers.len(),
                    "averageFps": self.performance.average_fps()
                }))
            }
            _ => Err(format!("unsupported DevTools method: {method}")),
        }
    }
}
