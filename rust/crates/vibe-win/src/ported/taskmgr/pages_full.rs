//! Full NT 5.1 `taskmgr.exe` page and dialog implementations plus Windows 10/11 extensions.
//!
//! Covers:
//! 1. `NetPageProc` (`netpage.cpp`): adapter table, utilization history ring buffer, scale auto-fit.
//! 2. `TaskPageProc` (`taskpage.cpp`): Applications list and window management actions.
//! 3. `UserPageProc` (`userpage.cpp`): Terminal Services sessions table, Disconnect/Logoff/Send Message.
//! 4. `AffinityDlgProc` & `ColSelectDlgProc` (`procpage.cpp`), `NewDeskDlgProc` (`main.cpp`).
//! 5. Modern Windows 10/11 extensions: Efficiency Mode, GPU/NPU/Disk I/O 60s performance counters,
//!    Startup Apps Impact, App History, and Live Search Filter.

use std::cmp::Ordering;
use std::collections::{BTreeMap, VecDeque};

use super::rc::*;
use super::state::*;
use super::wndproc::*;

// Additional Win32 window message constants used by page/dialog procedures.
pub const WM_SHOWWINDOW: u32 = 0x0018;
pub const WM_SYSCOLORCHANGE: u32 = 0x0015;
pub const WM_SETTINGCHANGE: u32 = 0x001A;
pub const WM_DRAWITEM: u32 = 0x002B;
pub const WM_LBUTTONDOWN: u32 = 0x0201;
pub const WM_LBUTTONUP: u32 = 0x0202;
pub const NM_DBLCLK: u32 = 0xFFFF_FFFD; // (0U - 3U)

// Dialog control IDs from resource.h
// PORT-REF: taskmgr.exe:resource.h:IDC_DESKTOPNAME
pub const IDC_DESKTOPNAME: u16 = 1058;
pub const IDC_STARTEXPLORER: u16 = 1059;
pub const IDC_IMAGENAME: u16 = 1061;
pub const IDC_PID: u16 = 1062;
pub const IDC_SESSIONID: u16 = 1087;
pub const IDC_USERNAME: u16 = 1088;
// PORT-REF: taskmgr.exe:resource.h:IDC_CPU0
pub const IDC_CPU0: u16 = 2000;
// PORT-REF: taskmgr.exe:resource.h:IDC_NICGRAPH
pub const IDC_NICGRAPH: u16 = 2500;

/// NT 5.1 history ring capacity (`HIST_SIZE` in `precomp.h`).
// PORT-REF: taskmgr.exe:precomp.h:HIST_SIZE
pub const NET_HIST_SIZE: usize = 2000;

/// NT 5.1 fixed-point utilization shift (`PERCENT_SHIFT` in `netpage.cpp`).
// PORT-REF: taskmgr.exe:netpage.cpp:PERCENT_SHIFT
pub const PERCENT_SHIFT: u64 = 10_000_000;

/// NT 5.1 original CPU limit (`MAX_PROCESSOR` in `precomp.h`).
// PORT-REF: taskmgr.exe:precomp.h:MAX_PROCESSOR
pub const MAX_PROCESSOR_NT51: usize = 32;

/// Extended host core count limit for modern multi-core affinity masks.
pub const MAX_HOST_CPUS: usize = 128;

// ============================================================================
// 1. NetPageProc (netpage.cpp)
// ============================================================================

/// Network adapter operational state (`CAdapter::GetAdapterText` in `netpage.cpp`).
// PORT-REF: taskmgr.exe:netpage.cpp:CAdapter::GetAdapterText
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NetAdapterState {
    Operational,
    NonOperational,
    Unreachable,
    Disconnected,
    Connecting,
    Connected,
}

impl NetAdapterState {
    pub fn label(self) -> &'static str {
        match self {
            Self::Operational => "Operational",
            Self::NonOperational => "Non-operational",
            Self::Unreachable => "Unreachable",
            Self::Disconnected => "Disconnected",
            Self::Connecting => "Connecting",
            Self::Connected => "Connected",
        }
    }
}

/// One network utilization sample stored in basis points (100 = 1.00%, 10000 = 100.00%).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct NetUtilSample {
    pub sent_bp: u32,
    pub received_bp: u32,
}

impl NetUtilSample {
    pub fn total_bp(self) -> u32 {
        self.sent_bp.saturating_add(self.received_bp).min(10_000)
    }
}

/// Live utilization history ring buffer matching `ulHistory[2][HIST_SIZE]` in `pages.h`.
// PORT-REF: taskmgr.exe:pages.h:ADAPTER_INFO
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NetHistoryRing {
    capacity: usize,
    samples: VecDeque<NetUtilSample>,
}

impl Default for NetHistoryRing {
    fn default() -> Self {
        Self::new(NET_HIST_SIZE)
    }
}

impl NetHistoryRing {
    pub fn new(capacity: usize) -> Self {
        let cap = capacity.max(1);
        Self {
            capacity: cap,
            samples: VecDeque::with_capacity(cap.min(256)),
        }
    }

    pub fn capacity(&self) -> usize {
        self.capacity
    }

    pub fn len(&self) -> usize {
        self.samples.len()
    }

    pub fn is_empty(&self) -> bool {
        self.samples.is_empty()
    }

    /// Pushes a new sample at the front (newest first, matching `memmove` in `CAdapter::Update`).
    // PORT-REF: taskmgr.exe:netpage.cpp:CAdapter::GetAdapterHistory
    pub fn push(&mut self, sample: NetUtilSample) {
        if self.samples.len() >= self.capacity {
            self.samples.pop_back();
        }
        self.samples.push_front(sample);
    }

    pub fn latest(&self) -> Option<NetUtilSample> {
        self.samples.front().copied()
    }

    pub fn clear(&mut self) {
        self.samples.clear();
    }

    pub fn iter(&self) -> impl Iterator<Item = &NetUtilSample> {
        self.samples.iter()
    }

    /// Computes the maximum plotted percentage (0..=100) across the visible history window.
    // PORT-REF: taskmgr.exe:netpage.cpp:CNetPage::DrawGraph
    pub fn max_plotted_pct(
        &self,
        window: usize,
        graph_sent: bool,
        graph_recv: bool,
        graph_total: bool,
    ) -> f64 {
        let mut max_bp = 0u32;
        for sample in self.samples.iter().take(window) {
            if graph_sent {
                max_bp = max_bp.max(sample.sent_bp);
            }
            if graph_recv {
                max_bp = max_bp.max(sample.received_bp);
            }
            if graph_total {
                max_bp = max_bp.max(sample.total_bp());
            }
        }
        f64::from(max_bp) / 100.0
    }
}

/// Auto-fit zoom and scale ceiling matching `CNetPage::DrawAdapterGraph` (`netpage.cpp:3276`).
// PORT-REF: taskmgr.exe:netpage.cpp:CNetPage::DrawAdapterGraph
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NetScaleFit {
    pub zoom: u32,
    pub scale_top_pct: u32,
}

/// Computes NT 5.1 exact auto-scale zoom factor and top percentage ceiling.
///
/// Steps from `netpage.cpp:3278`:
/// - `max < 1%`  -> zoom 100 (1% full scale)
/// - `max < 5%`  -> zoom 20  (5% full scale)
/// - `max < 25%` -> zoom 4   (25% full scale)
/// - `max < 50%` -> zoom 2   (50% full scale)
/// - otherwise   -> zoom 1   (100% full scale)
// PORT-REF: taskmgr.exe:netpage.cpp:CNetPage::DrawAdapterGraph
pub fn compute_net_auto_scale(max_pct: f64, auto_size: bool) -> NetScaleFit {
    if !auto_size {
        return NetScaleFit {
            zoom: 1,
            scale_top_pct: 100,
        };
    }
    if max_pct < 1.0 {
        NetScaleFit {
            zoom: 100,
            scale_top_pct: 1,
        }
    } else if max_pct < 5.0 {
        NetScaleFit {
            zoom: 20,
            scale_top_pct: 5,
        }
    } else if max_pct < 25.0 {
        NetScaleFit {
            zoom: 4,
            scale_top_pct: 25,
        }
    } else if max_pct < 50.0 {
        NetScaleFit {
            zoom: 2,
            scale_top_pct: 50,
        }
    } else {
        NetScaleFit {
            zoom: 1,
            scale_top_pct: 100,
        }
    }
}

/// Full per-adapter metrics for the Networking page (`netpage.cpp`).
// PORT-REF: taskmgr.exe:netpage.cpp:CAdapter::GetAdapterStat
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NetAdapterFull {
    pub name: String,
    pub description: String,
    pub link_speed_bps: u64,
    pub state: NetAdapterState,
    pub bytes_sent: u64,
    pub bytes_received: u64,
    pub bytes_sent_interval: u64,
    pub bytes_received_interval: u64,
    pub utilization_bp: u32,
    pub history: NetHistoryRing,
    pub scale_fit: NetScaleFit,
}

impl NetAdapterFull {
    pub fn new(name: &str, description: &str, link_speed_mbps: u64, state: NetAdapterState) -> Self {
        Self {
            name: name.to_string(),
            description: description.to_string(),
            link_speed_bps: link_speed_mbps.saturating_mul(1_000_000),
            state,
            bytes_sent: 0,
            bytes_received: 0,
            bytes_sent_interval: 0,
            bytes_received_interval: 0,
            utilization_bp: 0,
            history: NetHistoryRing::new(NET_HIST_SIZE),
            scale_fit: NetScaleFit {
                zoom: 100,
                scale_top_pct: 1,
            },
        }
    }

    /// Formats link speed matching `CNetPage::SimplifyNumber` (`bps`, `Kbps`, `Mbps`, `Gbps`).
    // PORT-REF: taskmgr.exe:netpage.cpp:CNetPage::SimplifyNumber
    pub fn link_speed_text(&self) -> String {
        if self.link_speed_bps >= 1_000_000_000 {
            format!("{} Gbps", self.link_speed_bps / 1_000_000_000)
        } else if self.link_speed_bps >= 1_000_000 {
            format!("{} Mbps", self.link_speed_bps / 1_000_000)
        } else if self.link_speed_bps >= 1_000 {
            format!("{} Kbps", self.link_speed_bps / 1_000)
        } else {
            format!("{} bps", self.link_speed_bps)
        }
    }

    /// Formats network utilization percentage matching `CNetPage::FloatToString`.
    // PORT-REF: taskmgr.exe:netpage.cpp:CNetPage::FloatToString
    pub fn utilization_text(&self) -> String {
        let whole = self.utilization_bp / 100;
        let frac = self.utilization_bp % 100;
        format!("{whole}.{frac:02}%")
    }

    /// Formats a Networking page table cell for `col`.
    // PORT-REF: taskmgr.exe:netpage.cpp:CAdapter::GetAdapterText
    pub fn format_column(&self, col: NetColumnId) -> String {
        match col {
            NetColumnId::AdapterName => self.name.clone(),
            NetColumnId::AdapterDesc => self.description.clone(),
            NetColumnId::NetworkUtil => self.utilization_text(),
            NetColumnId::LinkSpeed => self.link_speed_text(),
            NetColumnId::State => self.state.label().to_string(),
            NetColumnId::BytesSent => format_comma_u64(self.bytes_sent),
            NetColumnId::BytesRec => format_comma_u64(self.bytes_received),
            NetColumnId::BytesTotal => {
                format_comma_u64(self.bytes_sent.saturating_add(self.bytes_received))
            }
            NetColumnId::BytesSentPerInter => format_comma_u64(self.bytes_sent_interval),
            NetColumnId::BytesRecPerInter => format_comma_u64(self.bytes_received_interval),
            NetColumnId::BytesTotalPerInter => format_comma_u64(
                self.bytes_sent_interval
                    .saturating_add(self.bytes_received_interval),
            ),
            NetColumnId::BytesSentThru => {
                let bp = self.history.latest().map(|s| s.sent_bp).unwrap_or(0);
                format!("{}.{:02}%", bp / 100, bp % 100)
            }
            NetColumnId::BytesRecThru => {
                let bp = self.history.latest().map(|s| s.received_bp).unwrap_or(0);
                format!("{}.{:02}%", bp / 100, bp % 100)
            }
            NetColumnId::BytesTotalThru => self.utilization_text(),
            _ => "0".to_string(),
        }
    }

    /// Records one sampling tick and updates utilization, cumulative counters, and history ring.
    pub fn record_sample(
        &mut self,
        delta_sent_bytes: u64,
        delta_recv_bytes: u64,
        interval_ms: u32,
        auto_size: bool,
        graph_sent: bool,
        graph_recv: bool,
        graph_total: bool,
    ) {
        self.bytes_sent = self.bytes_sent.saturating_add(delta_sent_bytes);
        self.bytes_received = self.bytes_received.saturating_add(delta_recv_bytes);
        self.bytes_sent_interval = delta_sent_bytes;
        self.bytes_received_interval = delta_recv_bytes;

        let ms = u64::from(interval_ms.max(1));
        let sent_bp = compute_util_bp(delta_sent_bytes, self.link_speed_bps, ms);
        let recv_bp = compute_util_bp(delta_recv_bytes, self.link_speed_bps, ms);
        let sample = NetUtilSample {
            sent_bp,
            received_bp: recv_bp,
        };
        self.utilization_bp = sample.total_bp();
        self.history.push(sample);

        let max_pct = self
            .history
            .max_plotted_pct(NET_HIST_SIZE, graph_sent, graph_recv, graph_total);
        self.scale_fit = compute_net_auto_scale(max_pct, auto_size);
    }

    /// Resets cumulative counters and clears utilization history (`CAdapter::Reset`).
    // PORT-REF: taskmgr.exe:netpage.cpp:CAdapter::Reset
    pub fn reset(&mut self) {
        self.bytes_sent = 0;
        self.bytes_received = 0;
        self.bytes_sent_interval = 0;
        self.bytes_received_interval = 0;
        self.utilization_bp = 0;
        self.history.clear();
        self.scale_fit = NetScaleFit {
            zoom: 100,
            scale_top_pct: 1,
        };
    }

    pub fn to_summary(&self) -> NetAdapterInfo {
        NetAdapterInfo {
            name: self.name.clone(),
            description: self.description.clone(),
            utilization_pct: (self.utilization_bp / 100).min(100) as u8,
            link_speed_mbps: (self.link_speed_bps / 1_000_000) as u32,
            state: self.state.label().to_string(),
            bytes_sent: self.bytes_sent,
            bytes_received: self.bytes_received,
        }
    }
}

fn compute_util_bp(delta_bytes: u64, link_speed_bps: u64, interval_ms: u64) -> u32 {
    if link_speed_bps == 0 || interval_ms == 0 {
        return 0;
    }
    // bits_per_sec = delta_bytes * 8 * 1000 / interval_ms
    // basis_points = bits_per_sec * 10000 / link_speed_bps
    let numerator = (delta_bytes as u128)
        .saturating_mul(8)
        .saturating_mul(1_000)
        .saturating_mul(10_000);
    let denom = (link_speed_bps as u128).saturating_mul(interval_ms as u128);
    if denom == 0 {
        return 0;
    }
    (numerator / denom).min(10_000) as u32
}

/// Comma-formats an unsigned integer matching `CNetPage::CommaNumber`.
// PORT-REF: taskmgr.exe:netpage.cpp:CNetPage::CommaNumber
pub fn format_comma_u64(value: u64) -> String {
    let digits = value.to_string();
    let mut out = String::with_capacity(digits.len() + digits.len() / 3);
    let len = digits.len();
    for (idx, ch) in digits.chars().enumerate() {
        if idx > 0 && (len - idx) % 3 == 0 {
            out.push(',');
        }
        out.push(ch);
    }
    out
}

/// Networking page state (`CNetPage` in `netpage.cpp`).
// PORT-REF: taskmgr.exe:netpage.cpp:CNetPage
#[derive(Debug, Clone, Default)]
pub struct NetPageState {
    pub adapters: Vec<NetAdapterFull>,
    pub first_visible_adapter: usize,
    pub graph_draws: u64,
    pub initialized: bool,
    pub drag_deferred: bool,
}

impl NetPageState {
    pub fn new() -> Self {
        Self::default()
    }

    /// Syncs adapter summaries into `CTaskMgr::adapters`.
    pub fn sync_to_mgr(&self, mgr: &mut CTaskMgr) {
        mgr.adapters = self.adapters.iter().map(NetAdapterFull::to_summary).collect();
    }

    /// Records a tick for an adapter and syncs summary state back to `CTaskMgr`.
    pub fn record_adapter_tick(
        &mut self,
        mgr: &mut CTaskMgr,
        adapter_idx: usize,
        delta_sent_bytes: u64,
        delta_recv_bytes: u64,
    ) -> bool {
        let Some(adapter) = self.adapters.get_mut(adapter_idx) else {
            return false;
        };
        let interval = mgr.options.timer_interval_ms.max(500);
        adapter.record_sample(
            delta_sent_bytes,
            delta_recv_bytes,
            interval,
            mgr.options.auto_size,
            mgr.options.graph_bytes_sent,
            mgr.options.graph_bytes_received,
            mgr.options.graph_bytes_total,
        );
        self.sync_to_mgr(mgr);
        true
    }

    /// Resets all adapters (`CNetPage::Reset`).
    // PORT-REF: taskmgr.exe:netpage.cpp:CNetPage::Reset
    pub fn reset_all(&mut self, mgr: &mut CTaskMgr) {
        for adapter in &mut self.adapters {
            adapter.reset();
        }
        self.sync_to_mgr(mgr);
    }

    /// Recomputes auto-fit scale for the visible adapter pane (`CNetPage::DrawAdapterGraph`).
    // PORT-REF: taskmgr.exe:netpage.cpp:CNetPage::DrawAdapterGraph
    pub fn draw_adapter_graph(&mut self, mgr: &CTaskMgr, pane: usize) -> Option<NetScaleFit> {
        let idx = self.first_visible_adapter + pane;
        let adapter = self.adapters.get_mut(idx)?;
        let max_pct = adapter.history.max_plotted_pct(
            NET_HIST_SIZE,
            mgr.options.graph_bytes_sent,
            mgr.options.graph_bytes_received,
            mgr.options.graph_bytes_total,
        );
        adapter.scale_fit = compute_net_auto_scale(max_pct, mgr.options.auto_size);
        self.graph_draws = self.graph_draws.saturating_add(1);
        Some(adapter.scale_fit)
    }

    /// Returns formatted rows for the Networking adapter table using active columns.
    pub fn table_rows(&self, active_cols: &[NetColumnId]) -> Vec<Vec<String>> {
        self.adapters
            .iter()
            .map(|adapter| {
                active_cols
                    .iter()
                    .map(|&col| adapter.format_column(col))
                    .collect()
            })
            .collect()
    }
}

/// Networking page dialog procedure (`NetPageProc` in `netpage.cpp`).
// PORT-REF: taskmgr.exe:netpage.cpp:NetPageProc
pub fn net_page_proc(
    mgr: &mut CTaskMgr,
    net: &mut NetPageState,
    msg: u32,
    wparam: usize,
    lparam: isize,
) -> isize {
    match msg {
        WM_INITDIALOG => {
            net.initialized = true;
            net.sync_to_mgr(mgr);
            1
        }
        WM_SHOWWINDOW | WM_SIZE => 1,
        WM_LBUTTONDOWN | WM_LBUTTONUP => {
            if mgr.options.no_title {
                net.drag_deferred = true;
            }
            0
        }
        WM_COMMAND => {
            let cmd_id = (wparam & 0xFFFF) as u16;
            if cmd_id == IDM_NETRESET {
                net.reset_all(mgr);
                mgr.on_timer(false);
                return 1;
            }
            if matches!(
                cmd_id,
                IDM_NETCOL
                    | IDM_SHOWALLDATA
                    | IDM_BYTESSENT
                    | IDM_BYTESRECEIVED
                    | IDM_BYTESTOTAL
                    | IDM_SHOWSCALE
                    | IDM_AUTOSIZE
                    | IDM_TABALWAYSACTIVE
            ) {
                main_wnd_on_command(mgr, cmd_id, false);
                for pane in 0..net.adapters.len() {
                    net.draw_adapter_graph(mgr, pane);
                }
                return 1;
            }
            0
        }
        WM_DRAWITEM => {
            let ctl_id = (wparam & 0xFFFF) as u16;
            if ctl_id >= IDC_NICGRAPH {
                let pane = usize::from(ctl_id - IDC_NICGRAPH);
                if net.draw_adapter_graph(mgr, pane).is_some() {
                    return 1;
                }
            }
            0
        }
        WM_LBUTTONDBLCLK | WM_NCLBUTTONDBLCLK => {
            let _ = lparam;
            main_window_proc(mgr, msg, wparam, lparam)
        }
        _ => 0,
    }
}

/// Networking column selector dialog state (`NetColSelectDlgProc` in `netpage.cpp`).
// PORT-REF: taskmgr.exe:netpage.cpp:NetColSelectDlgProc
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NetColSelectDlgState {
    pub selected: Vec<NetColumnId>,
    pub dialog_result: Option<u16>,
}

impl Default for NetColSelectDlgState {
    fn default() -> Self {
        Self {
            selected: DEFAULT_NET_COLS.to_vec(),
            dialog_result: None,
        }
    }
}

/// Networking Select Columns dialog procedure (`NetColSelectDlgProc` in `netpage.cpp`).
// PORT-REF: taskmgr.exe:netpage.cpp:NetColSelectDlgProc
pub fn net_col_select_dlg_proc(
    mgr: &mut CTaskMgr,
    dlg: &mut NetColSelectDlgState,
    msg: u32,
    wparam: usize,
    _lparam: isize,
) -> isize {
    match msg {
        WM_INITDIALOG => {
            dlg.selected = mgr.options.active_net_cols.clone();
            dlg.dialog_result = None;
            1
        }
        WM_COMMAND => {
            let cmd = (wparam & 0xFFFF) as u16;
            match cmd {
                IDOK => {
                    if !dlg.selected.is_empty() {
                        mgr.options.active_net_cols = dlg.selected.clone();
                    }
                    dlg.dialog_result = Some(IDOK);
                    1
                }
                IDCANCEL => {
                    dlg.dialog_result = Some(IDCANCEL);
                    1
                }
                _ => 0,
            }
        }
        _ => 0,
    }
}

// ============================================================================
// 2. TaskPageProc (taskpage.cpp)
// ============================================================================

/// Applications page state (`CTaskPage` in `taskpage.cpp`).
// PORT-REF: taskmgr.exe:taskpage.cpp:CTaskPage
#[derive(Debug, Clone, Default)]
pub struct TaskPageState {
    pub initialized: bool,
    pub show_sel_always: bool,
    pub run_restricted: bool,
    pub paused: bool,
    pub drag_deferred: bool,
}

impl TaskPageState {
    pub fn new() -> Self {
        Self::default()
    }

    /// Formats a task entry into `(Task, Status, WinStation, Desktop)` strings.
    // PORT-REF: taskmgr.exe:taskpage.cpp:CTaskPage::UpdateTaskListview
    pub fn format_task_row(task: &TaskInfo) -> [String; 4] {
        [
            task.window_title.clone(),
            task.status_text().to_string(),
            task.winsta.clone(),
            task.desktop.clone(),
        ]
    }

    pub fn switch_to(mgr: &mut CTaskMgr) -> bool {
        task_page_on_command(mgr, IDM_TASK_SWITCHTO, false)
    }

    pub fn bring_to_front(mgr: &mut CTaskMgr) -> bool {
        task_page_on_command(mgr, IDM_TASK_BRINGTOFRONT, false)
    }

    pub fn minimize(mgr: &mut CTaskMgr) -> bool {
        task_page_on_command(mgr, IDM_TASK_MINIMIZE, false)
    }

    pub fn maximize(mgr: &mut CTaskMgr) -> bool {
        task_page_on_command(mgr, IDM_TASK_MAXIMIZE, false)
    }

    pub fn cascade(mgr: &mut CTaskMgr) -> bool {
        task_page_on_command(mgr, IDM_TASK_CASCADE, false)
    }

    pub fn tile_horizontally(mgr: &mut CTaskMgr) -> bool {
        task_page_on_command(mgr, IDM_TASK_TILEHORZ, false)
    }

    pub fn tile_vertically(mgr: &mut CTaskMgr) -> bool {
        task_page_on_command(mgr, IDM_TASK_TILEVERT, false)
    }

    pub fn end_task(mgr: &mut CTaskMgr, force: bool) -> bool {
        task_page_on_command(mgr, IDM_TASK_ENDTASK, force)
    }

    pub fn go_to_process(mgr: &mut CTaskMgr) -> bool {
        task_page_on_command(mgr, IDM_TASK_FINDPROCESS, false)
    }
}

/// Applications page dialog procedure (`TaskPageProc` in `taskpage.cpp`).
// PORT-REF: taskmgr.exe:taskpage.cpp:TaskPageProc
pub fn task_page_proc(
    mgr: &mut CTaskMgr,
    page: &mut TaskPageState,
    msg: u32,
    wparam: usize,
    lparam: isize,
) -> isize {
    match msg {
        WM_INITDIALOG => {
            page.initialized = true;
            page.show_sel_always = true;
            // NT 5.1 returns FALSE so Activate() sets focus explicitly.
            0
        }
        WM_LBUTTONDOWN | WM_LBUTTONUP => {
            if mgr.options.no_title {
                page.drag_deferred = true;
            }
            0
        }
        WM_COMMAND => {
            let cmd_id = (wparam & 0xFFFF) as u16;
            let ctrl_down = ((wparam >> 16) & 0x0008) != 0;
            if cmd_id == IDM_RUN && page.run_restricted {
                return 0;
            }
            if task_page_on_command(mgr, cmd_id, ctrl_down) {
                1
            } else {
                0
            }
        }
        WM_NOTIFY => {
            let ctl_id = (wparam & 0xFFFF) as u16;
            let code = ((wparam >> 16) & 0xFFFF) as u32;
            if ctl_id == IDC_TASKLIST {
                if code == (LVN_COLUMNCLICK & 0xFFFF) {
                    let col = match lparam as usize {
                        0 => TaskColumnId::TaskName,
                        1 => TaskColumnId::TaskStatus,
                        2 => TaskColumnId::TaskWinStation,
                        _ => TaskColumnId::TaskDesktop,
                    };
                    mgr.click_task_column(col);
                    return 1;
                }
                if code == (NM_DBLCLK & 0xFFFF) {
                    task_page_on_command(mgr, IDC_SWITCHTO, false);
                    return 1;
                }
            }
            0
        }
        WM_CONTEXTMENU => {
            let ctl_id = (wparam & 0xFFFF) as u16;
            if ctl_id == IDC_TASKLIST {
                page.paused = true;
                let hit_task = lparam != 0;
                mgr.active_context_menu = Some(mgr.build_task_context_menu(hit_task));
                return 1;
            }
            0
        }
        WM_MENUSELECT => {
            let flags = ((wparam >> 16) & 0xFFFF) as u16;
            if flags == 0xFFFF {
                page.paused = false;
            }
            0
        }
        WM_SIZE | WM_SETTINGCHANGE | WM_SYSCOLORCHANGE => 1,
        _ => 0,
    }
}

// ============================================================================
// 3. UserPageProc (userpage.cpp)
// ============================================================================

/// Terminal Services session state (`WTS_CONNECTSTATE_CLASS` in `userpage.cpp`).
// PORT-REF: taskmgr.exe:userpage.cpp:g_aStatusStrings
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WtsSessionState {
    Active,
    Connected,
    ConnectQuery,
    Shadow,
    Disconnected,
    Idle,
    Listen,
    Reset,
    Down,
    Init,
}

impl WtsSessionState {
    pub fn label(self) -> &'static str {
        match self {
            Self::Active => "Active",
            Self::Connected => "Connected",
            Self::ConnectQuery => "ConnectQuery",
            Self::Shadow => "Shadow",
            Self::Disconnected => "Disconnected",
            Self::Idle => "Idle",
            Self::Listen => "Listen",
            Self::Reset => "Reset",
            Self::Down => "Down",
            Self::Init => "Init",
        }
    }

    pub fn from_status_str(s: &str) -> Self {
        if s.eq_ignore_ascii_case("Active") {
            Self::Active
        } else if s.eq_ignore_ascii_case("Disconnected") {
            Self::Disconnected
        } else if s.eq_ignore_ascii_case("Connected") {
            Self::Connected
        } else if s.eq_ignore_ascii_case("Idle") {
            Self::Idle
        } else if s.eq_ignore_ascii_case("Shadow") {
            Self::Shadow
        } else {
            Self::Active
        }
    }
}

/// Host-visible actions emitted by `UserPageProc` (`CUserPage::HandleWMCOMMAND`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UserPageAction {
    DisconnectSession(u32),
    LogoffSession(u32),
    SendMessage {
        session_id: u32,
        title: String,
        message: String,
    },
    ConnectSession(u32),
    RemoteControlSession(u32),
    OpenUserColumnsDialog,
}

/// Users page state (`CUserPage` in `userpage.cpp`).
// PORT-REF: taskmgr.exe:userpage.cpp:CUserPage
#[derive(Debug, Clone, Default)]
pub struct UserPageState {
    pub initialized: bool,
    pub my_session_id: u32,
    pub selected_session_ids: Vec<u32>,
    pub sort_column: Option<UserColumnId>,
    pub sort_direction: i32,
    pub paused: bool,
    pub drag_deferred: bool,
    pub confirmed: bool,
    pub send_msg_title: String,
    pub send_msg_body: String,
    pub actions: Vec<UserPageAction>,
}

impl UserPageState {
    pub fn new(my_session_id: u32) -> Self {
        Self {
            initialized: false,
            my_session_id,
            selected_session_ids: Vec::new(),
            sort_column: Some(UserColumnId::UserName),
            sort_direction: 1,
            paused: false,
            drag_deferred: false,
            confirmed: true,
            send_msg_title: String::new(),
            send_msg_body: String::new(),
            actions: Vec::new(),
        }
    }

    pub fn take_actions(&mut self) -> Vec<UserPageAction> {
        std::mem::take(&mut self.actions)
    }

    /// Formats a session row into `[User, ID, Status, Client Name, Session]`.
    /// Matches `userpage.cpp:944` where disconnected sessions display an empty client name.
    // PORT-REF: taskmgr.exe:userpage.cpp:CUserPage::UpdateUserListview
    pub fn format_session_row(mgr: &CTaskMgr, session: &UserSessionInfo) -> [String; 5] {
        let user_col = if mgr.options.show_domain_names && !session.domain_name.is_empty() {
            format!("{}\\{}", session.domain_name, session.user_name)
        } else {
            session.user_name.clone()
        };
        let state = WtsSessionState::from_status_str(&session.status);
        let client_col = if state == WtsSessionState::Disconnected {
            String::new()
        } else {
            session.client_name.clone()
        };
        [
            user_col,
            session.session_id.to_string(),
            session.status.clone(),
            client_col,
            session.winsta_name.clone(),
        ]
    }

    /// Sorts `mgr.users` by the clicked Users page column.
    // PORT-REF: taskmgr.exe:userpage.cpp:CUserInfo::Compare
    pub fn click_user_column(&mut self, mgr: &mut CTaskMgr, col: UserColumnId) {
        if self.sort_column == Some(col) {
            self.sort_direction *= -1;
        } else {
            self.sort_column = Some(col);
            self.sort_direction = 1;
        }
        let dir = self.sort_direction;
        mgr.users.sort_by(|a, b| {
            let ord = match col {
                UserColumnId::UserName => a
                    .user_name
                    .to_ascii_lowercase()
                    .cmp(&b.user_name.to_ascii_lowercase()),
                UserColumnId::SessionId => a.session_id.cmp(&b.session_id),
                UserColumnId::SessionStatus => a
                    .status
                    .to_ascii_lowercase()
                    .cmp(&b.status.to_ascii_lowercase()),
                UserColumnId::ClientName => {
                    let ca = if WtsSessionState::from_status_str(&a.status)
                        == WtsSessionState::Disconnected
                    {
                        ""
                    } else {
                        a.client_name.as_str()
                    };
                    let cb = if WtsSessionState::from_status_str(&b.status)
                        == WtsSessionState::Disconnected
                    {
                        ""
                    } else {
                        b.client_name.as_str()
                    };
                    ca.to_ascii_lowercase().cmp(&cb.to_ascii_lowercase())
                }
                UserColumnId::WinStaName => a
                    .winsta_name
                    .to_ascii_lowercase()
                    .cmp(&b.winsta_name.to_ascii_lowercase()),
            };
            let primary = if dir < 0 { ord.reverse() } else { ord };
            if primary == Ordering::Equal {
                a.session_id.cmp(&b.session_id)
            } else {
                primary
            }
        });
    }

    /// Builds `IDR_USER_CONTEXT` with per-selection enablement (`userpage.cpp`).
    // PORT-REF: taskmgr.exe:userpage.cpp:CUserPage::HandleUserListContextMenu
    pub fn build_user_context_menu(&self, mgr: &CTaskMgr) -> Vec<RuntimeMenuItem> {
        let selected: Vec<&UserSessionInfo> = mgr
            .users
            .iter()
            .filter(|u| self.selected_session_ids.contains(&u.session_id))
            .collect();
        let any_selected = !selected.is_empty();
        let single = selected.len() == 1;
        let can_disconnect = selected
            .iter()
            .any(|u| WtsSessionState::from_status_str(&u.status) != WtsSessionState::Disconnected);
        let can_connect = single && selected[0].session_id != self.my_session_id;
        let can_remote = single
            && selected[0].session_id != self.my_session_id
            && WtsSessionState::from_status_str(&selected[0].status) == WtsSessionState::Active;

        vec![
            RuntimeMenuItem::Command {
                id: IDM_SENDMESSAGE,
                label: "&Send Message...",
                checked: false,
                radio_checked: false,
                enabled: any_selected,
                default_item: false,
            },
            RuntimeMenuItem::Separator,
            RuntimeMenuItem::Command {
                id: IDM_CONNECT,
                label: "&Connect",
                checked: false,
                radio_checked: false,
                enabled: can_connect,
                default_item: false,
            },
            RuntimeMenuItem::Command {
                id: IDM_DISCONNECT,
                label: "&Disconnect",
                checked: false,
                radio_checked: false,
                enabled: can_disconnect,
                default_item: false,
            },
            RuntimeMenuItem::Command {
                id: IDM_LOGOFF,
                label: "&Log Off",
                checked: false,
                radio_checked: false,
                enabled: any_selected,
                default_item: false,
            },
            RuntimeMenuItem::Command {
                id: IDM_REMOTECONTROL,
                label: "Remote Control",
                checked: false,
                radio_checked: false,
                enabled: can_remote,
                default_item: false,
            },
        ]
    }

    /// Processes `CUserPage::HandleWMCOMMAND` (`userpage.cpp:1503`), deferring our own session
    /// (`my_session_id`) until after all other selected sessions on Disconnect / Logoff.
    // PORT-REF: taskmgr.exe:userpage.cpp:CUserPage::HandleWMCOMMAND
    pub fn handle_command(&mut self, mgr: &mut CTaskMgr, cmd_id: u16) -> bool {
        if self.selected_session_ids.is_empty() {
            return false;
        }
        if matches!(cmd_id, IDM_DISCONNECT | IDM_LOGOFF) && !self.confirmed {
            return false;
        }

        let target_ids: Vec<u32> = mgr
            .users
            .iter()
            .filter(|u| self.selected_session_ids.contains(&u.session_id))
            .map(|u| u.session_id)
            .collect();
        if target_ids.is_empty() {
            return false;
        }

        // Order targets so my_session_id runs last on Disconnect / Logoff (`iFinalOne` logic).
        let mut ordered = Vec::with_capacity(target_ids.len());
        let mut deferred_self = None;
        for sid in target_ids {
            if matches!(cmd_id, IDM_DISCONNECT | IDM_LOGOFF) && sid == self.my_session_id {
                deferred_self = Some(sid);
            } else {
                ordered.push(sid);
            }
        }
        if let Some(self_sid) = deferred_self {
            ordered.push(self_sid);
        }

        let mut need_refresh = false;
        for sid in ordered {
            match cmd_id {
                IDM_SENDMESSAGE => {
                    self.actions.push(UserPageAction::SendMessage {
                        session_id: sid,
                        title: self.send_msg_title.clone(),
                        message: self.send_msg_body.clone(),
                    });
                }
                IDM_DISCONNECT => {
                    if let Some(user) = mgr.users.iter_mut().find(|u| u.session_id == sid) {
                        user.status = WtsSessionState::Disconnected.label().to_string();
                    }
                    self.actions.push(UserPageAction::DisconnectSession(sid));
                    need_refresh = true;
                }
                IDM_LOGOFF => {
                    mgr.users.retain(|u| u.session_id != sid);
                    self.selected_session_ids.retain(|&s| s != sid);
                    self.actions.push(UserPageAction::LogoffSession(sid));
                    need_refresh = true;
                }
                IDM_CONNECT => {
                    if let Some(user) = mgr.users.iter_mut().find(|u| u.session_id == sid) {
                        user.status = WtsSessionState::Active.label().to_string();
                    }
                    self.actions.push(UserPageAction::ConnectSession(sid));
                }
                IDM_REMOTECONTROL => {
                    self.actions.push(UserPageAction::RemoteControlSession(sid));
                }
                _ => return false,
            }
        }

        self.paused = false;
        if need_refresh {
            mgr.on_timer(false);
        }
        true
    }
}

/// Users page dialog procedure (`UserPageProc` in `userpage.cpp`).
// PORT-REF: taskmgr.exe:userpage.cpp:UserPageProc
pub fn user_page_proc(
    mgr: &mut CTaskMgr,
    page: &mut UserPageState,
    msg: u32,
    wparam: usize,
    lparam: isize,
) -> isize {
    match msg {
        WM_INITDIALOG => {
            page.initialized = true;
            0
        }
        WM_LBUTTONDOWN | WM_LBUTTONUP => {
            if mgr.options.no_title {
                page.drag_deferred = true;
            }
            0
        }
        WM_COMMAND => {
            let cmd_id = (wparam & 0xFFFF) as u16;
            match cmd_id {
                IDM_USERCOLS => {
                    page.actions.push(UserPageAction::OpenUserColumnsDialog);
                    main_wnd_on_command(mgr, IDM_USERCOLS, false);
                    1
                }
                IDM_SHOWDOMAINNAMES => {
                    main_wnd_on_command(mgr, IDM_SHOWDOMAINNAMES, false);
                    1
                }
                _ => isize::from(page.handle_command(mgr, cmd_id)),
            }
        }
        WM_NOTIFY => {
            let ctl_id = (wparam & 0xFFFF) as u16;
            let code = ((wparam >> 16) & 0xFFFF) as u32;
            if ctl_id == IDC_USERLIST && code == (LVN_COLUMNCLICK & 0xFFFF) {
                let col = match lparam as usize {
                    0 => UserColumnId::UserName,
                    1 => UserColumnId::SessionId,
                    2 => UserColumnId::SessionStatus,
                    3 => UserColumnId::ClientName,
                    _ => UserColumnId::WinStaName,
                };
                page.click_user_column(mgr, col);
                return 1;
            }
            0
        }
        WM_CONTEXTMENU => {
            let ctl_id = (wparam & 0xFFFF) as u16;
            if ctl_id == IDC_USERLIST {
                page.paused = true;
                mgr.active_context_menu = Some(page.build_user_context_menu(mgr));
                return 1;
            }
            0
        }
        WM_MENUSELECT => {
            let flags = ((wparam >> 16) & 0xFFFF) as u16;
            if flags == 0xFFFF {
                page.paused = false;
            }
            0
        }
        WM_SIZE | WM_SETTINGCHANGE | WM_SYSCOLORCHANGE => 1,
        _ => 0,
    }
}

// ============================================================================
// 4. AffinityDlgProc, ColSelectDlgProc (procpage.cpp) & NewDeskDlgProc (main.cpp)
// ============================================================================

/// Processor Affinity dialog state (`AffinityDlgProc` in `procpage.cpp`).
/// Supports per-CPU bitmask selection up to the host core count (up to `MAX_HOST_CPUS`).
// PORT-REF: taskmgr.exe:procpage.cpp:AffinityDlgProc
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AffinityDlgState {
    pub pid: u32,
    pub host_cpu_count: usize,
    pub affinity_mask: u128,
    pub cpu_checked: Vec<bool>,
    pub dialog_result: Option<u16>,
    pub error_message: Option<String>,
}

impl AffinityDlgState {
    pub fn new(pid: u32, host_cpu_count: usize, initial_mask: u128) -> Self {
        let count = host_cpu_count.clamp(1, MAX_HOST_CPUS);
        let mut cpu_checked = vec![false; count];
        for (i, slot) in cpu_checked.iter_mut().enumerate() {
            *slot = (initial_mask & (1u128 << i)) != 0;
        }
        Self {
            pid,
            host_cpu_count: count,
            affinity_mask: initial_mask,
            cpu_checked,
            dialog_result: None,
            error_message: None,
        }
    }

    pub fn set_cpu(&mut self, cpu_idx: usize, enabled: bool) -> bool {
        if let Some(slot) = self.cpu_checked.get_mut(cpu_idx) {
            *slot = enabled;
            true
        } else {
            false
        }
    }

    pub fn select_all(&mut self) {
        for slot in &mut self.cpu_checked {
            *slot = true;
        }
    }

    pub fn clear_all(&mut self) {
        for slot in &mut self.cpu_checked {
            *slot = false;
        }
    }

    pub fn mask_u32(&self) -> u32 {
        self.affinity_mask as u32
    }

    pub fn mask_u64(&self) -> u64 {
        self.affinity_mask as u64
    }
}

/// Processor Affinity dialog procedure (`AffinityDlgProc` in `procpage.cpp`).
// PORT-REF: taskmgr.exe:procpage.cpp:AffinityDlgProc
pub fn affinity_dlg_proc(
    dlg: &mut AffinityDlgState,
    msg: u32,
    wparam: usize,
    lparam: isize,
) -> isize {
    match msg {
        WM_INITDIALOG => {
            if lparam != 0 {
                dlg.affinity_mask = lparam as u128;
            }
            dlg.dialog_result = None;
            dlg.error_message = None;
            for i in 0..dlg.host_cpu_count {
                dlg.cpu_checked[i] = (dlg.affinity_mask & (1u128 << i)) != 0;
            }
            1
        }
        WM_COMMAND => {
            let cmd = (wparam & 0xFFFF) as u16;
            match cmd {
                IDCANCEL => {
                    dlg.dialog_result = Some(IDCANCEL);
                    1
                }
                IDOK => {
                    let mut mask = 0u128;
                    for (i, &checked) in dlg.cpu_checked.iter().enumerate() {
                        if checked {
                            mask |= 1u128 << i;
                        }
                    }
                    if mask == 0 {
                        // Cannot set affinity to "none" (procpage.cpp:3320).
                        dlg.error_message = Some(IDS_NOAFFINITYMASK.to_string());
                        return 0;
                    }
                    dlg.affinity_mask = mask;
                    dlg.error_message = None;
                    dlg.dialog_result = Some(IDOK);
                    1
                }
                id if id >= IDC_CPU0 => {
                    let cpu_idx = usize::from(id - IDC_CPU0);
                    if let Some(slot) = dlg.cpu_checked.get_mut(cpu_idx) {
                        *slot = !*slot;
                        return 1;
                    }
                    0
                }
                _ => 0,
            }
        }
        _ => 0,
    }
}

/// Commits an accepted `AffinityDlgState` to `CTaskMgr` (`CProcPage::SetAffinity`).
// PORT-REF: taskmgr.exe:procpage.cpp:CProcPage::SetAffinity
pub fn apply_affinity_dialog(mgr: &mut CTaskMgr, dlg: &AffinityDlgState) -> bool {
    if dlg.dialog_result != Some(IDOK) {
        return false;
    }
    let mask_u32 = if dlg.affinity_mask == 0 {
        0
    } else if (dlg.affinity_mask as u32) != 0 {
        dlg.affinity_mask as u32
    } else {
        // High-core mask (>32 CPUs): preserve nonzero low bit for legacy u32 field.
        1
    };
    mgr.set_affinity(dlg.pid, mask_u32)
}

/// Process Select Columns dialog state (`ColSelectDlgProc` in `procpage.cpp`).
// PORT-REF: taskmgr.exe:procpage.cpp:ColSelectDlgProc
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ColSelectDlgState {
    pub checked: [bool; NUM_PROC_COLUMNS],
    pub ts_enabled: bool,
    pub username_visible: bool,
    pub session_id_visible: bool,
    pub dialog_result: Option<u16>,
}

impl Default for ColSelectDlgState {
    fn default() -> Self {
        let mut checked = [false; NUM_PROC_COLUMNS];
        for &col in DEFAULT_PROC_COLS {
            checked[col as usize] = true;
        }
        Self {
            checked,
            ts_enabled: true,
            username_visible: true,
            session_id_visible: true,
            dialog_result: None,
        }
    }
}

impl ColSelectDlgState {
    pub fn set_column(&mut self, col: ProcColumnId, enabled: bool) {
        // Image Name (column 0) is always mandatory in procpage.cpp:397.
        if col == ProcColumnId::ImageName {
            self.checked[0] = true;
            return;
        }
        self.checked[col as usize] = enabled;
    }

    pub fn is_checked(&self, col: ProcColumnId) -> bool {
        self.checked[col as usize]
    }
}

/// Process Select Columns dialog procedure (`ColSelectDlgProc` in `procpage.cpp`).
// PORT-REF: taskmgr.exe:procpage.cpp:ColSelectDlgProc
pub fn col_select_dlg_proc(
    mgr: &mut CTaskMgr,
    dlg: &mut ColSelectDlgState,
    msg: u32,
    wparam: usize,
    _lparam: isize,
) -> isize {
    match msg {
        WM_INITDIALOG => {
            dlg.checked = [false; NUM_PROC_COLUMNS];
            dlg.checked[ProcColumnId::ImageName as usize] = true;
            dlg.username_visible = dlg.ts_enabled;
            dlg.session_id_visible = dlg.ts_enabled;
            for &col in &mgr.options.active_proc_cols {
                dlg.checked[col as usize] = true;
            }
            dlg.dialog_result = None;
            1
        }
        WM_COMMAND => {
            let cmd = (wparam & 0xFFFF) as u16;
            match cmd {
                IDOK => {
                    let mut next_cols = vec![ProcColumnId::ImageName];
                    for def in PROC_COLUMNS.iter().skip(1) {
                        if dlg.checked[def.id as usize] {
                            next_cols.push(def.id);
                        }
                    }
                    mgr.options.active_proc_cols = next_cols;
                    mgr.on_timer(false);
                    dlg.dialog_result = Some(IDOK);
                    1
                }
                IDCANCEL => {
                    dlg.dialog_result = Some(IDCANCEL);
                    1
                }
                id if id >= IDC_IMAGENAME && usize::from(id - IDC_IMAGENAME) < NUM_PROC_COLUMNS => {
                    let idx = usize::from(id - IDC_IMAGENAME);
                    if idx > 0 {
                        dlg.checked[idx] = !dlg.checked[idx];
                    }
                    1
                }
                _ => 0,
            }
        }
        _ => 0,
    }
}

/// Create New Desktop dialog data (`NewDesktopInfo` in `main.cpp:3544`).
// PORT-REF: taskmgr.exe:main.cpp:NewDesktopInfo
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewDesktopInfo {
    pub name: String,
    pub start_explorer: bool,
    pub dialog_result: Option<u16>,
}

impl Default for NewDesktopInfo {
    fn default() -> Self {
        Self {
            name: "Desktop0".to_string(),
            start_explorer: true,
            dialog_result: None,
        }
    }
}

/// Finds the first unused `Desktop<N>` name (`CreateNewDesktop` in `main.cpp:3629`).
// PORT-REF: taskmgr.exe:main.cpp:CreateNewDesktop
pub fn next_available_desktop_name(existing_desktops: &[&str]) -> String {
    for i in 0u32.. {
        let candidate = format!("Desktop{i}");
        if !existing_desktops
            .iter()
            .any(|d| d.eq_ignore_ascii_case(&candidate))
        {
            return candidate;
        }
    }
    "Desktop0".to_string()
}

/// Create New Desktop dialog procedure (`NewDeskDlgProc` in `main.cpp:3550`).
// PORT-REF: taskmgr.exe:main.cpp:NewDeskDlgProc
pub fn new_desk_dlg_proc(
    info: &mut NewDesktopInfo,
    msg: u32,
    wparam: usize,
    _lparam: isize,
) -> isize {
    match msg {
        WM_INITDIALOG => {
            info.dialog_result = None;
            1
        }
        WM_COMMAND => {
            let cmd = (wparam & 0xFFFF) as u16;
            match cmd {
                IDC_STARTEXPLORER => {
                    info.start_explorer = !info.start_explorer;
                    1
                }
                IDOK => {
                    if info.name.trim().is_empty() {
                        return 0;
                    }
                    info.dialog_result = Some(IDOK);
                    1
                }
                IDCANCEL => {
                    info.dialog_result = Some(IDCANCEL);
                    1
                }
                _ => 0,
            }
        }
        _ => 0,
    }
}

// ============================================================================
// 5. Modern Windows 10/11 200% Extensions
// ============================================================================

/// Win32 `PROCESS_POWER_THROTTLING_CURRENT_VERSION` (Windows 10/11 EcoQoS / Efficiency Mode).
pub const PROCESS_POWER_THROTTLING_CURRENT_VERSION: u32 = 1;

/// Win32 `PROCESS_POWER_THROTTLING_EXECUTION_SPEED` flag for Efficiency Mode.
pub const PROCESS_POWER_THROTTLING_EXECUTION_SPEED: u32 = 0x0000_0001;

/// Mirrors `PROCESS_POWER_THROTTLING_STATE` passed to `SetProcessInformation`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProcessPowerThrottlingState {
    pub version: u32,
    pub control_mask: u32,
    pub state_mask: u32,
}

impl ProcessPowerThrottlingState {
    pub fn efficiency_enabled() -> Self {
        Self {
            version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
            control_mask: PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
            state_mask: PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
        }
    }

    pub fn efficiency_disabled() -> Self {
        Self {
            version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
            control_mask: PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
            state_mask: 0,
        }
    }

    pub fn is_efficiency_mode(self) -> bool {
        (self.control_mask & PROCESS_POWER_THROTTLING_EXECUTION_SPEED) != 0
            && (self.state_mask & PROCESS_POWER_THROTTLING_EXECUTION_SPEED) != 0
    }
}

/// Tracks per-process Efficiency Mode state and saved priority for restoration.
#[derive(Debug, Clone, Default)]
pub struct EfficiencyModeTracker {
    throttling: BTreeMap<u32, ProcessPowerThrottlingState>,
    saved_priority: BTreeMap<u32, PriorityClass>,
}

impl EfficiencyModeTracker {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn is_enabled(&self, pid: u32) -> bool {
        self.throttling
            .get(&pid)
            .map(|s| s.is_efficiency_mode())
            .unwrap_or(false)
    }

    pub fn state_for(&self, pid: u32) -> Option<ProcessPowerThrottlingState> {
        self.throttling.get(&pid).copied()
    }

    /// Toggles Windows 11 Efficiency Mode (`PROCESS_POWER_THROTTLING_EXECUTION_SPEED`) for `pid`.
    /// Refuses critical system processes; lowers priority to `Idle` while active and restores on disable.
    pub fn set_efficiency_mode(
        &mut self,
        mgr: &mut CTaskMgr,
        pid: u32,
        enable: bool,
    ) -> Result<ProcessPowerThrottlingState, &'static str> {
        if mgr.is_system_process(pid) {
            return Err("Efficiency mode cannot be applied to a critical system process.");
        }
        let Some(proc_info) = mgr.processes.iter_mut().find(|p| p.pid == pid) else {
            return Err("Process not found.");
        };

        if enable {
            if !self.is_enabled(pid) {
                self.saved_priority.insert(pid, proc_info.priority);
            }
            let state = ProcessPowerThrottlingState::efficiency_enabled();
            self.throttling.insert(pid, state);
            proc_info.priority = PriorityClass::Idle;
            Ok(state)
        } else {
            let state = ProcessPowerThrottlingState::efficiency_disabled();
            self.throttling.insert(pid, state);
            if let Some(prev) = self.saved_priority.remove(&pid) {
                proc_info.priority = prev;
            }
            Ok(state)
        }
    }
}

/// 60-second history buffer length for modern Windows 10/11 Performance graphs.
pub const PERF_60S_HISTORY_LEN: usize = 60;

/// Fixed-capacity 60-second ring buffer for live GPU, NPU, and Disk I/O counters.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HistoryRing60<T> {
    buf: VecDeque<T>,
}

impl<T> Default for HistoryRing60<T> {
    fn default() -> Self {
        Self::new()
    }
}

impl<T> HistoryRing60<T> {
    pub fn new() -> Self {
        Self {
            buf: VecDeque::with_capacity(PERF_60S_HISTORY_LEN),
        }
    }

    pub fn push(&mut self, value: T) {
        if self.buf.len() >= PERF_60S_HISTORY_LEN {
            self.buf.pop_front();
        }
        self.buf.push_back(value);
    }

    pub fn len(&self) -> usize {
        self.buf.len()
    }

    pub fn is_empty(&self) -> bool {
        self.buf.is_empty()
    }

    pub fn clear(&mut self) {
        self.buf.clear();
    }

    pub fn latest(&self) -> Option<&T> {
        self.buf.back()
    }

    pub fn iter(&self) -> impl Iterator<Item = &T> {
        self.buf.iter()
    }
}

impl HistoryRing60<u8> {
    pub fn peak(&self) -> u8 {
        self.buf.iter().copied().max().unwrap_or(0)
    }

    pub fn average(&self) -> u8 {
        if self.buf.is_empty() {
            return 0;
        }
        let sum: u32 = self.buf.iter().map(|&v| u32::from(v)).sum();
        (sum / self.buf.len() as u32) as u8
    }
}

impl HistoryRing60<u64> {
    pub fn peak(&self) -> u64 {
        self.buf.iter().copied().max().unwrap_or(0)
    }
}

/// Live GPU performance counters with 60s engine history ring buffers.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GpuPerfCounters {
    pub adapter_name: String,
    pub driver_version: String,
    pub util_3d_pct: u8,
    pub util_copy_pct: u8,
    pub util_video_decode_pct: u8,
    pub util_video_encode_pct: u8,
    pub dedicated_mem_used_mb: u64,
    pub dedicated_mem_total_mb: u64,
    pub shared_mem_used_mb: u64,
    pub shared_mem_total_mb: u64,
    pub temperature_c: u16,
    pub history_3d: HistoryRing60<u8>,
    pub history_copy: HistoryRing60<u8>,
    pub history_video_decode: HistoryRing60<u8>,
    pub history_video_encode: HistoryRing60<u8>,
}

impl GpuPerfCounters {
    pub fn new(adapter_name: &str, driver_version: &str, dedicated_mem_total_mb: u64) -> Self {
        Self {
            adapter_name: adapter_name.to_string(),
            driver_version: driver_version.to_string(),
            util_3d_pct: 0,
            util_copy_pct: 0,
            util_video_decode_pct: 0,
            util_video_encode_pct: 0,
            dedicated_mem_used_mb: 0,
            dedicated_mem_total_mb,
            shared_mem_used_mb: 0,
            shared_mem_total_mb: 0,
            temperature_c: 0,
            history_3d: HistoryRing60::new(),
            history_copy: HistoryRing60::new(),
            history_video_decode: HistoryRing60::new(),
            history_video_encode: HistoryRing60::new(),
        }
    }

    pub fn record_sample(&mut self) {
        self.history_3d.push(self.util_3d_pct.min(100));
        self.history_copy.push(self.util_copy_pct.min(100));
        self.history_video_decode
            .push(self.util_video_decode_pct.min(100));
        self.history_video_encode
            .push(self.util_video_encode_pct.min(100));
    }

    /// Overall GPU utilization (max across active engines, matching Windows 11 Task Manager).
    pub fn overall_util_pct(&self) -> u8 {
        self.util_3d_pct
            .max(self.util_copy_pct)
            .max(self.util_video_decode_pct)
            .max(self.util_video_encode_pct)
            .min(100)
    }
}

/// Live NPU (Neural Processing Unit) performance counters with 60s history ring buffer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NpuPerfCounters {
    pub device_name: String,
    pub driver_version: String,
    pub compute_util_pct: u8,
    pub dedicated_mem_used_mb: u64,
    pub dedicated_mem_total_mb: u64,
    pub shared_mem_used_mb: u64,
    pub shared_mem_total_mb: u64,
    pub rated_tops: u32,
    pub history_compute: HistoryRing60<u8>,
}

impl NpuPerfCounters {
    pub fn new(device_name: &str, driver_version: &str, rated_tops: u32) -> Self {
        Self {
            device_name: device_name.to_string(),
            driver_version: driver_version.to_string(),
            compute_util_pct: 0,
            dedicated_mem_used_mb: 0,
            dedicated_mem_total_mb: 0,
            shared_mem_used_mb: 0,
            shared_mem_total_mb: 0,
            rated_tops,
            history_compute: HistoryRing60::new(),
        }
    }

    pub fn record_sample(&mut self) {
        self.history_compute.push(self.compute_util_pct.min(100));
    }
}

/// Storage media classification shown on the modern Disk Performance page.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DiskMediaType {
    Nvme,
    Ssd,
    Hdd,
    Virtual,
}

impl DiskMediaType {
    pub fn label(self) -> &'static str {
        match self {
            Self::Nvme => "SSD (NVMe)",
            Self::Ssd => "SSD",
            Self::Hdd => "HDD",
            Self::Virtual => "Virtual Disk",
        }
    }
}

/// Live Disk I/O performance counters with 60s active time and throughput history ring buffers.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiskPerfCounters {
    pub disk_index: u32,
    pub model_name: String,
    pub media_type: DiskMediaType,
    pub capacity_gb: u64,
    pub active_time_pct: u8,
    /// Average response time in tenths of a millisecond (e.g. `12` = `1.2 ms`).
    pub avg_response_time_ms_x10: u32,
    pub read_speed_kbps: u64,
    pub write_speed_kbps: u64,
    pub queue_length: u32,
    pub history_active: HistoryRing60<u8>,
    pub history_read_kbps: HistoryRing60<u64>,
    pub history_write_kbps: HistoryRing60<u64>,
}

impl DiskPerfCounters {
    pub fn new(disk_index: u32, model_name: &str, media_type: DiskMediaType, capacity_gb: u64) -> Self {
        Self {
            disk_index,
            model_name: model_name.to_string(),
            media_type,
            capacity_gb,
            active_time_pct: 0,
            avg_response_time_ms_x10: 0,
            read_speed_kbps: 0,
            write_speed_kbps: 0,
            queue_length: 0,
            history_active: HistoryRing60::new(),
            history_read_kbps: HistoryRing60::new(),
            history_write_kbps: HistoryRing60::new(),
        }
    }

    pub fn record_sample(&mut self) {
        self.history_active.push(self.active_time_pct.min(100));
        self.history_read_kbps.push(self.read_speed_kbps);
        self.history_write_kbps.push(self.write_speed_kbps);
    }

    pub fn avg_response_time_text(&self) -> String {
        format!(
            "{}.{} ms",
            self.avg_response_time_ms_x10 / 10,
            self.avg_response_time_ms_x10 % 10
        )
    }
}

/// Aggregates modern Performance page hardware counters (GPU, NPU, Disk I/O).
#[derive(Debug, Clone, Default)]
pub struct ModernPerfCounters {
    pub gpus: Vec<GpuPerfCounters>,
    pub npus: Vec<NpuPerfCounters>,
    pub disks: Vec<DiskPerfCounters>,
}

impl ModernPerfCounters {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn record_all_samples(&mut self) {
        for gpu in &mut self.gpus {
            gpu.record_sample();
        }
        for npu in &mut self.npus {
            npu.record_sample();
        }
        for disk in &mut self.disks {
            disk.record_sample();
        }
    }
}

/// Startup impact rating shown on the Windows 10/11 Startup Apps page.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartupImpact {
    High,
    Medium,
    Low,
    NotMeasured,
}

impl StartupImpact {
    pub fn label(self) -> &'static str {
        match self {
            Self::High => "High",
            Self::Medium => "Medium",
            Self::Low => "Low",
            Self::NotMeasured => "Not measured",
        }
    }

    pub fn rank(self) -> u8 {
        match self {
            Self::High => 3,
            Self::Medium => 2,
            Self::Low => 1,
            Self::NotMeasured => 0,
        }
    }
}

/// Startup app enablement state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartupStatus {
    Enabled,
    Disabled,
}

impl StartupStatus {
    pub fn label(self) -> &'static str {
        match self {
            Self::Enabled => "Enabled",
            Self::Disabled => "Disabled",
        }
    }
}

/// Single Startup Apps table entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartupAppEntry {
    pub id: u32,
    pub name: String,
    pub publisher: String,
    pub status: StartupStatus,
    pub impact: StartupImpact,
    pub command_line: String,
    pub last_bios_impact_ms: Option<u32>,
}

/// Startup Apps page manager with Enable/Disable toggles and impact sorting.
#[derive(Debug, Clone, Default)]
pub struct StartupAppsPage {
    pub entries: Vec<StartupAppEntry>,
}

impl StartupAppsPage {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn toggle_enabled(&mut self, id: u32) -> Option<StartupStatus> {
        let entry = self.entries.iter_mut().find(|e| e.id == id)?;
        entry.status = match entry.status {
            StartupStatus::Enabled => StartupStatus::Disabled,
            StartupStatus::Disabled => StartupStatus::Enabled,
        };
        Some(entry.status)
    }

    pub fn set_enabled(&mut self, id: u32, enabled: bool) -> bool {
        let Some(entry) = self.entries.iter_mut().find(|e| e.id == id) else {
            return false;
        };
        entry.status = if enabled {
            StartupStatus::Enabled
        } else {
            StartupStatus::Disabled
        };
        true
    }

    pub fn sort_by_impact_desc(&mut self) {
        self.entries.sort_by(|a, b| {
            b.impact
                .rank()
                .cmp(&a.impact.rank())
                .then_with(|| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()))
        });
    }

    pub fn enabled_count(&self) -> usize {
        self.entries
            .iter()
            .filter(|e| e.status == StartupStatus::Enabled)
            .count()
    }
}

/// Single App History entry tracking cumulative UWP/app resource usage.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppHistoryEntry {
    pub app_name: String,
    pub package_id: String,
    pub publisher: String,
    pub cpu_time_ms: u64,
    pub network_bytes: u64,
    pub metered_network_bytes: u64,
    pub tile_updates_bytes: u64,
    pub notifications_bytes: u64,
}

impl AppHistoryEntry {
    pub fn new(app_name: &str, package_id: &str, publisher: &str) -> Self {
        Self {
            app_name: app_name.to_string(),
            package_id: package_id.to_string(),
            publisher: publisher.to_string(),
            cpu_time_ms: 0,
            network_bytes: 0,
            metered_network_bytes: 0,
            tile_updates_bytes: 0,
            notifications_bytes: 0,
        }
    }

    /// Formats cumulative CPU time as `H:MM:SS`.
    pub fn cpu_time_text(&self) -> String {
        let total_secs = self.cpu_time_ms / 1000;
        let hours = total_secs / 3600;
        let mins = (total_secs % 3600) / 60;
        let secs = total_secs % 60;
        format!("{hours}:{mins:02}:{secs:02}")
    }
}

/// App History page state (`CPU time`, `Network`, `Tile updates`, `Delete usage history`).
#[derive(Debug, Clone, Default)]
pub struct AppHistoryPage {
    pub entries: Vec<AppHistoryEntry>,
}

impl AppHistoryPage {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn record_usage(
        &mut self,
        package_id: &str,
        delta_cpu_ms: u64,
        delta_network_bytes: u64,
        delta_tile_updates_bytes: u64,
    ) -> bool {
        let Some(entry) = self
            .entries
            .iter_mut()
            .find(|e| e.package_id.eq_ignore_ascii_case(package_id))
        else {
            return false;
        };
        entry.cpu_time_ms = entry.cpu_time_ms.saturating_add(delta_cpu_ms);
        entry.network_bytes = entry.network_bytes.saturating_add(delta_network_bytes);
        entry.tile_updates_bytes = entry
            .tile_updates_bytes
            .saturating_add(delta_tile_updates_bytes);
        true
    }

    /// Resets all usage counters (`Delete usage history` action in Windows 10/11 Task Manager).
    pub fn delete_usage_history(&mut self) {
        for entry in &mut self.entries {
            entry.cpu_time_ms = 0;
            entry.network_bytes = 0;
            entry.metered_network_bytes = 0;
            entry.tile_updates_bytes = 0;
            entry.notifications_bytes = 0;
        }
    }

    pub fn sort_by_cpu_desc(&mut self) {
        self.entries.sort_by(|a, b| {
            b.cpu_time_ms
                .cmp(&a.cpu_time_ms)
                .then_with(|| a.app_name.to_ascii_lowercase().cmp(&b.app_name.to_ascii_lowercase()))
        });
    }

    pub fn sort_by_network_desc(&mut self) {
        self.entries.sort_by(|a, b| {
            b.network_bytes
                .cmp(&a.network_bytes)
                .then_with(|| a.app_name.to_ascii_lowercase().cmp(&b.app_name.to_ascii_lowercase()))
        });
    }
}

/// Live Search Filter matching processes, startup apps, and app history by name, publisher, or PID.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct LiveSearchFilter {
    pub query: String,
    pub publishers_by_pid: BTreeMap<u32, String>,
}

impl LiveSearchFilter {
    pub fn new(query: &str) -> Self {
        Self {
            query: query.to_string(),
            publishers_by_pid: BTreeMap::new(),
        }
    }

    pub fn set_query(&mut self, query: &str) {
        self.query = query.to_string();
    }

    pub fn set_publisher(&mut self, pid: u32, publisher: &str) {
        self.publishers_by_pid.insert(pid, publisher.to_string());
    }

    /// Matches a process against `query` by `image_name`, `publisher`, or decimal `PID`.
    pub fn matches_process(&self, proc_info: &ProcInfo) -> bool {
        let needle = self.query.trim().to_ascii_lowercase();
        if needle.is_empty() {
            return true;
        }
        if proc_info.image_name.to_ascii_lowercase().contains(&needle) {
            return true;
        }
        if proc_info.pid.to_string().contains(&needle) {
            return true;
        }
        if let Some(pub_name) = self.publishers_by_pid.get(&proc_info.pid) {
            if pub_name.to_ascii_lowercase().contains(&needle) {
                return true;
            }
        }
        false
    }

    pub fn filter_processes<'a>(&self, procs: &'a [ProcInfo]) -> Vec<&'a ProcInfo> {
        procs.iter().filter(|p| self.matches_process(p)).collect()
    }

    pub fn filter_startup_apps<'a>(&self, apps: &'a [StartupAppEntry]) -> Vec<&'a StartupAppEntry> {
        let needle = self.query.trim().to_ascii_lowercase();
        if needle.is_empty() {
            return apps.iter().collect();
        }
        apps.iter()
            .filter(|a| {
                a.name.to_ascii_lowercase().contains(&needle)
                    || a.publisher.to_ascii_lowercase().contains(&needle)
            })
            .collect()
    }

    pub fn filter_app_history<'a>(&self, apps: &'a [AppHistoryEntry]) -> Vec<&'a AppHistoryEntry> {
        let needle = self.query.trim().to_ascii_lowercase();
        if needle.is_empty() {
            return apps.iter().collect();
        }
        apps.iter()
            .filter(|a| {
                a.app_name.to_ascii_lowercase().contains(&needle)
                    || a.publisher.to_ascii_lowercase().contains(&needle)
                    || a.package_id.to_ascii_lowercase().contains(&needle)
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_mgr() -> CTaskMgr {
        let mut mgr = CTaskMgr::new();
        mgr.processor_count = 16;
        mgr.options.timer_interval_ms = 1000;
        mgr.processes = vec![
            ProcInfo::new(0, 0, "System Idle Process", "SYSTEM"),
            ProcInfo::new(500, 4, "csrss.exe", "SYSTEM"),
            ProcInfo::new(1200, 500, "explorer.exe", "vida"),
            ProcInfo::new(2400, 1200, "chrome.exe", "vida"),
            ProcInfo::new(3100, 1200, "notepad.exe", "vida"),
        ];
        mgr.tasks = vec![
            TaskInfo {
                hwnd: 0x2001,
                pid: 2400,
                tid: 2401,
                window_title: "vibeOS Docs - Chrome".to_string(),
                winsta: "WinSta0".to_string(),
                desktop: "Default".to_string(),
                hung: false,
            },
            TaskInfo {
                hwnd: 0x2002,
                pid: 3100,
                tid: 3101,
                window_title: "notes.txt - Notepad".to_string(),
                winsta: "WinSta0".to_string(),
                desktop: "Default".to_string(),
                hung: true,
            },
        ];
        mgr.users = vec![
            UserSessionInfo {
                user_name: "vida".to_string(),
                domain_name: "VIBEBOX".to_string(),
                session_id: 1,
                status: "Active".to_string(),
                client_name: "CONSOLE".to_string(),
                winsta_name: "Console".to_string(),
            },
            UserSessionInfo {
                user_name: "admin".to_string(),
                domain_name: "VIBEBOX".to_string(),
                session_id: 2,
                status: "Active".to_string(),
                client_name: "RDP-CLIENT01".to_string(),
                winsta_name: "RDP-Tcp#1".to_string(),
            },
            UserSessionInfo {
                user_name: "guest".to_string(),
                domain_name: "VIBEBOX".to_string(),
                session_id: 3,
                status: "Disconnected".to_string(),
                client_name: "OLD-CLIENT".to_string(),
                winsta_name: "".to_string(),
            },
        ];
        mgr
    }

    #[test]
    fn net_page_adapter_table_ring_buffer_and_scale_auto_fit() {
        let mut mgr = test_mgr();
        let mut net = NetPageState::new();
        net.adapters.push(NetAdapterFull::new(
            "Local Area Connection",
            "Intel PRO/1000 MT Network Connection",
            100,
            NetAdapterState::Operational,
        ));

        assert_eq!(net_page_proc(&mut mgr, &mut net, WM_INITDIALOG, 0, 0), 1);
        assert!(net.initialized);
        assert_eq!(mgr.adapters.len(), 1);

        // 50,000 bytes/sec on 100 Mbps link = 0.40% -> auto-scale zoom 100 (1% ceiling).
        assert!(net.record_adapter_tick(&mut mgr, 0, 20_000, 30_000));
        assert_eq!(net.adapters[0].utilization_bp, 40);
        assert_eq!(net.adapters[0].utilization_text(), "0.40%");
        assert_eq!(net.adapters[0].scale_fit, NetScaleFit { zoom: 100, scale_top_pct: 1 });

        // 400,000 bytes/sec on 100 Mbps link = 3.20% -> auto-scale zoom 20 (5% ceiling).
        assert!(net.record_adapter_tick(&mut mgr, 0, 150_000, 250_000));
        assert_eq!(net.adapters[0].utilization_bp, 320);
        assert_eq!(net.adapters[0].scale_fit, NetScaleFit { zoom: 20, scale_top_pct: 5 });

        // 1,500,000 bytes/sec on 100 Mbps link = 12.00% -> auto-scale zoom 4 (25% ceiling).
        assert!(net.record_adapter_tick(&mut mgr, 0, 500_000, 1_000_000));
        assert_eq!(net.adapters[0].scale_fit, NetScaleFit { zoom: 4, scale_top_pct: 25 });

        // 4,000,000 bytes/sec = 32.00% -> zoom 2 (50% ceiling).
        assert!(net.record_adapter_tick(&mut mgr, 0, 2_000_000, 2_000_000));
        assert_eq!(net.adapters[0].scale_fit, NetScaleFit { zoom: 2, scale_top_pct: 50 });

        // 8,000,000 bytes/sec = 64.00% -> zoom 1 (100% ceiling).
        assert!(net.record_adapter_tick(&mut mgr, 0, 4_000_000, 4_000_000));
        assert_eq!(net.adapters[0].scale_fit, NetScaleFit { zoom: 1, scale_top_pct: 100 });

        // Table columns include Adapter Name, Network Utilization, Link Speed, State, Bytes Sent/Received.
        let cols = [
            NetColumnId::AdapterName,
            NetColumnId::NetworkUtil,
            NetColumnId::LinkSpeed,
            NetColumnId::State,
            NetColumnId::BytesSent,
            NetColumnId::BytesRec,
        ];
        let rows = net.table_rows(&cols);
        assert_eq!(rows[0][0], "Local Area Connection");
        assert_eq!(rows[0][1], "64.00%");
        assert_eq!(rows[0][2], "100 Mbps");
        assert_eq!(rows[0][3], "Operational");
        assert_eq!(rows[0][4], "6,670,000");
        assert_eq!(rows[0][5], "7,280,000");

        // WM_DRAWITEM for IDC_NICGRAPH + 0 increments graph draws.
        assert_eq!(
            net_page_proc(&mut mgr, &mut net, WM_DRAWITEM, usize::from(IDC_NICGRAPH), 0),
            1
        );
        assert_eq!(net.graph_draws, 1);

        // IDM_NETRESET clears bytes and history.
        assert_eq!(
            net_page_proc(&mut mgr, &mut net, WM_COMMAND, usize::from(IDM_NETRESET), 0),
            1
        );
        assert_eq!(net.adapters[0].bytes_sent, 0);
        assert_eq!(net.adapters[0].bytes_received, 0);
        assert!(net.adapters[0].history.is_empty());
    }

    #[test]
    fn task_page_proc_lists_statuses_and_dispatches_all_actions() {
        let mut mgr = test_mgr();
        let mut page = TaskPageState::new();

        // WM_INITDIALOG returns 0 (FALSE) matching taskpage.cpp:2414.
        assert_eq!(task_page_proc(&mut mgr, &mut page, WM_INITDIALOG, 0, 0), 0);
        assert!(page.initialized);
        assert!(page.show_sel_always);

        let row0 = TaskPageState::format_task_row(&mgr.tasks[0]);
        let row1 = TaskPageState::format_task_row(&mgr.tasks[1]);
        assert_eq!(row0[1], "Running");
        assert_eq!(row1[1], "Not Responding");

        mgr.selected_task_hwnds = vec![0x2001, 0x2002];
        assert_eq!(
            task_page_proc(&mut mgr, &mut page, WM_COMMAND, usize::from(IDM_TASK_SWITCHTO), 0),
            1
        );
        assert_eq!(
            task_page_proc(&mut mgr, &mut page, WM_COMMAND, usize::from(IDM_TASK_BRINGTOFRONT), 0),
            1
        );
        assert_eq!(
            task_page_proc(&mut mgr, &mut page, WM_COMMAND, usize::from(IDM_TASK_MINIMIZE), 0),
            1
        );
        assert_eq!(
            task_page_proc(&mut mgr, &mut page, WM_COMMAND, usize::from(IDM_TASK_MAXIMIZE), 0),
            1
        );
        assert_eq!(
            task_page_proc(&mut mgr, &mut page, WM_COMMAND, usize::from(IDM_TASK_CASCADE), 0),
            1
        );
        assert_eq!(
            task_page_proc(&mut mgr, &mut page, WM_COMMAND, usize::from(IDM_TASK_TILEHORZ), 0),
            1
        );
        assert_eq!(
            task_page_proc(&mut mgr, &mut page, WM_COMMAND, usize::from(IDM_TASK_TILEVERT), 0),
            1
        );
        assert_eq!(
            task_page_proc(&mut mgr, &mut page, WM_COMMAND, usize::from(IDM_TASK_FINDPROCESS), 0),
            1
        );
        assert_eq!(mgr.options.current_page, TaskMgrPage::Processes);
        assert_eq!(mgr.selected_pid, Some(2400));

        // End Task removes selected tasks.
        assert_eq!(
            task_page_proc(&mut mgr, &mut page, WM_COMMAND, usize::from(IDM_TASK_ENDTASK), 0),
            1
        );
        assert!(mgr.tasks.is_empty());

        let actions = mgr.take_actions();
        assert!(actions.contains(&TaskMgrAction::SwitchToWindow(0x2001)));
        assert!(actions.iter().any(|a| matches!(a, TaskMgrAction::BringToFront(_))));
        assert!(actions.iter().any(|a| matches!(a, TaskMgrAction::MinimizeTasks(_))));
        assert!(actions.iter().any(|a| matches!(a, TaskMgrAction::MaximizeTasks(_))));
        assert!(actions.iter().any(|a| matches!(a, TaskMgrAction::CascadeTasks(_))));
        assert!(actions.iter().any(|a| matches!(a, TaskMgrAction::TileTasksHorz(_))));
        assert!(actions.iter().any(|a| matches!(a, TaskMgrAction::TileTasksVert(_))));
        assert!(actions.iter().any(|a| matches!(a, TaskMgrAction::EndTasks { .. })));
    }

    #[test]
    fn user_page_proc_sessions_disconnect_logoff_deferral_and_send_message() {
        let mut mgr = test_mgr();
        let mut page = UserPageState::new(1);

        assert_eq!(user_page_proc(&mut mgr, &mut page, WM_INITDIALOG, 0, 0), 0);
        assert!(page.initialized);

        // Disconnected session hides client name per userpage.cpp:944.
        let disc_row = UserPageState::format_session_row(&mgr, &mgr.users[2]);
        assert_eq!(disc_row[0], "guest");
        assert_eq!(disc_row[2], "Disconnected");
        assert_eq!(disc_row[3], "");

        // Send Message to session 2.
        page.selected_session_ids = vec![2];
        page.send_msg_title = "Maintenance".to_string();
        page.send_msg_body = "Reboot in 5 minutes".to_string();
        assert_eq!(
            user_page_proc(&mut mgr, &mut page, WM_COMMAND, usize::from(IDM_SENDMESSAGE), 0),
            1
        );
        assert_eq!(
            page.take_actions(),
            vec![UserPageAction::SendMessage {
                session_id: 2,
                title: "Maintenance".to_string(),
                message: "Reboot in 5 minutes".to_string(),
            }]
        );

        // Disconnect sessions 1 (self) and 2 -> session 2 must be disconnected before self (1).
        page.selected_session_ids = vec![1, 2];
        assert_eq!(
            user_page_proc(&mut mgr, &mut page, WM_COMMAND, usize::from(IDM_DISCONNECT), 0),
            1
        );
        assert_eq!(
            page.take_actions(),
            vec![
                UserPageAction::DisconnectSession(2),
                UserPageAction::DisconnectSession(1),
            ]
        );
        assert_eq!(mgr.users[0].status, "Disconnected");
        assert_eq!(mgr.users[1].status, "Disconnected");

        // Logoff session 3 removes it from mgr.users.
        page.selected_session_ids = vec![3];
        assert_eq!(
            user_page_proc(&mut mgr, &mut page, WM_COMMAND, usize::from(IDM_LOGOFF), 0),
            1
        );
        assert_eq!(page.take_actions(), vec![UserPageAction::LogoffSession(3)]);
        assert!(!mgr.users.iter().any(|u| u.session_id == 3));
    }

    #[test]
    fn affinity_colselect_and_newdesk_dialogs() {
        let mut mgr = test_mgr();

        // AffinityDlgProc with 64 host cores!
        let mut aff = AffinityDlgState::new(2400, 64, 0x05);
        assert_eq!(affinity_dlg_proc(&mut aff, WM_INITDIALOG, 0, 0), 1);
        assert!(aff.cpu_checked[0]);
        assert!(!aff.cpu_checked[1]);
        assert!(aff.cpu_checked[2]);

        // Reject empty affinity mask with IDS_NOAFFINITYMASK.
        aff.clear_all();
        assert_eq!(affinity_dlg_proc(&mut aff, WM_COMMAND, usize::from(IDOK), 0), 0);
        assert_eq!(aff.error_message.as_deref(), Some(IDS_NOAFFINITYMASK));
        assert_eq!(aff.dialog_result, None);

        // Toggle CPU 0 and CPU 40 (above NT 5.1 32-CPU cap).
        assert_eq!(affinity_dlg_proc(&mut aff, WM_COMMAND, usize::from(IDC_CPU0), 0), 1);
        assert_eq!(
            affinity_dlg_proc(&mut aff, WM_COMMAND, usize::from(IDC_CPU0 + 40), 0),
            1
        );
        assert_eq!(affinity_dlg_proc(&mut aff, WM_COMMAND, usize::from(IDOK), 0), 1);
        assert_eq!(aff.dialog_result, Some(IDOK));
        assert_eq!(aff.affinity_mask, (1u128 << 0) | (1u128 << 40));
        assert!(apply_affinity_dialog(&mut mgr, &aff));

        // ColSelectDlgProc keeps ImageName mandatory and applies checked columns.
        let mut cols = ColSelectDlgState::default();
        assert_eq!(col_select_dlg_proc(&mut mgr, &mut cols, WM_INITDIALOG, 0, 0), 1);
        cols.set_column(ProcColumnId::ImageName, false);
        assert!(cols.is_checked(ProcColumnId::ImageName));
        cols.set_column(ProcColumnId::Pid, true);
        cols.set_column(ProcColumnId::HandleCount, true);
        assert_eq!(
            col_select_dlg_proc(&mut mgr, &mut cols, WM_COMMAND, usize::from(IDOK), 0),
            1
        );
        assert_eq!(mgr.options.active_proc_cols[0], ProcColumnId::ImageName);
        assert!(mgr.options.active_proc_cols.contains(&ProcColumnId::Pid));
        assert!(mgr.options.active_proc_cols.contains(&ProcColumnId::HandleCount));

        // NewDeskDlgProc + next_available_desktop_name.
        assert_eq!(
            next_available_desktop_name(&["Default", "Desktop0", "Desktop1"]),
            "Desktop2"
        );
        let mut desk = NewDesktopInfo {
            name: "Desktop2".to_string(),
            start_explorer: true,
            dialog_result: None,
        };
        assert_eq!(new_desk_dlg_proc(&mut desk, WM_INITDIALOG, 0, 0), 1);
        assert_eq!(
            new_desk_dlg_proc(&mut desk, WM_COMMAND, usize::from(IDC_STARTEXPLORER), 0),
            1
        );
        assert!(!desk.start_explorer);
        assert_eq!(new_desk_dlg_proc(&mut desk, WM_COMMAND, usize::from(IDOK), 0), 1);
        assert_eq!(desk.dialog_result, Some(IDOK));
    }

    #[test]
    fn win11_efficiency_mode_gpu_npu_disk_startup_history_and_search() {
        let mut mgr = test_mgr();

        // 1. Efficiency Mode (PROCESS_POWER_THROTTLING_EXECUTION_SPEED).
        let mut eff = EfficiencyModeTracker::new();
        assert!(eff.set_efficiency_mode(&mut mgr, 500, true).is_err()); // csrss.exe blocked
        let state = eff.set_efficiency_mode(&mut mgr, 2400, true).unwrap();
        assert!(state.is_efficiency_mode());
        assert_eq!(state.state_mask, PROCESS_POWER_THROTTLING_EXECUTION_SPEED);
        assert_eq!(
            mgr.processes.iter().find(|p| p.pid == 2400).unwrap().priority,
            PriorityClass::Idle
        );
        let off = eff.set_efficiency_mode(&mut mgr, 2400, false).unwrap();
        assert!(!off.is_efficiency_mode());
        assert_eq!(
            mgr.processes.iter().find(|p| p.pid == 2400).unwrap().priority,
            PriorityClass::Normal
        );

        // 2. GPU / NPU / Disk I/O 60s history buffers.
        let mut modern = ModernPerfCounters::new();
        modern.gpus.push(GpuPerfCounters::new("RTX 4090", "566.14", 24_576));
        modern.npus.push(NpuPerfCounters::new("AMD XDNA 2 NPU", "32.0.203", 50));
        modern.disks.push(DiskPerfCounters::new(
            0,
            "Samsung 990 PRO 2TB",
            DiskMediaType::Nvme,
            2000,
        ));
        for i in 0..75u8 {
            modern.gpus[0].util_3d_pct = i % 100;
            modern.npus[0].compute_util_pct = (i * 2) % 100;
            modern.disks[0].active_time_pct = (i + 10) % 100;
            modern.disks[0].read_speed_kbps = u64::from(i) * 1024;
            modern.disks[0].avg_response_time_ms_x10 = 14;
            modern.record_all_samples();
        }
        assert_eq!(modern.gpus[0].history_3d.len(), PERF_60S_HISTORY_LEN);
        assert_eq!(modern.npus[0].history_compute.len(), PERF_60S_HISTORY_LEN);
        assert_eq!(modern.disks[0].history_active.len(), PERF_60S_HISTORY_LEN);
        assert_eq!(modern.disks[0].avg_response_time_text(), "1.4 ms");

        // 3. Startup Apps Impact + Enable/Disable toggle.
        let mut startup = StartupAppsPage::new();
        startup.entries.push(StartupAppEntry {
            id: 1,
            name: "Discord".to_string(),
            publisher: "Discord Inc.".to_string(),
            status: StartupStatus::Enabled,
            impact: StartupImpact::High,
            command_line: "Update.exe --processStart Discord.exe".to_string(),
            last_bios_impact_ms: Some(1450),
        });
        startup.entries.push(StartupAppEntry {
            id: 2,
            name: "Windows Security notification icon".to_string(),
            publisher: "Microsoft Corporation".to_string(),
            status: StartupStatus::Enabled,
            impact: StartupImpact::Low,
            command_line: "SecurityHealthSystray.exe".to_string(),
            last_bios_impact_ms: Some(120),
        });
        startup.entries.push(StartupAppEntry {
            id: 3,
            name: "Custom Tool".to_string(),
            publisher: "Unknown".to_string(),
            status: StartupStatus::Disabled,
            impact: StartupImpact::NotMeasured,
            command_line: "tool.exe".to_string(),
            last_bios_impact_ms: None,
        });
        assert_eq!(startup.enabled_count(), 2);
        assert_eq!(startup.toggle_enabled(1), Some(StartupStatus::Disabled));
        assert_eq!(startup.enabled_count(), 1);
        assert_eq!(StartupImpact::NotMeasured.label(), "Not measured");

        // 4. App History + Delete usage history.
        let mut history = AppHistoryPage::new();
        history.entries.push(AppHistoryEntry::new(
            "Microsoft Store",
            "Microsoft.WindowsStore",
            "Microsoft Corporation",
        ));
        assert!(history.record_usage("Microsoft.WindowsStore", 65_000, 12_500_000, 48_000));
        assert_eq!(history.entries[0].cpu_time_text(), "0:01:05");
        assert_eq!(history.entries[0].network_bytes, 12_500_000);
        assert_eq!(history.entries[0].tile_updates_bytes, 48_000);
        history.delete_usage_history();
        assert_eq!(history.entries[0].cpu_time_ms, 0);
        assert_eq!(history.entries[0].network_bytes, 0);

        // 5. Live Search Filter (name / publisher / PID).
        let mut search = LiveSearchFilter::new("");
        search.set_publisher(2400, "Google LLC");
        search.set_publisher(3100, "Microsoft Corporation");

        search.set_query("google");
        let by_pub = search.filter_processes(&mgr.processes);
        assert_eq!(by_pub.len(), 1);
        assert_eq!(by_pub[0].pid, 2400);

        search.set_query("3100");
        let by_pid = search.filter_processes(&mgr.processes);
        assert_eq!(by_pid.len(), 1);
        assert_eq!(by_pid[0].image_name, "notepad.exe");

        search.set_query("expl");
        let by_name = search.filter_processes(&mgr.processes);
        assert_eq!(by_name.len(), 1);
        assert_eq!(by_name[0].image_name, "explorer.exe");
    }
}
