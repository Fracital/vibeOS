// Chrome DevTools-inspired vibeDOS Profiler & Debugger.
// Tabs: Performance (timeline flamegraph/waterfall, MIPS/FPS/CPU sparkline, frame markers),
//       Heat Map (DLL/function CPU% heatbar + sortable table + HLE call tracker),
//       Debugger (registers, flags, CR0..CR4, disassembly, stack, memory hex dump, breakpoints).

import './devtoolsProfiler.css';

export type DevToolsTab = 'performance' | 'heatmap' | 'debugger';

export interface ProfilerTimelineSample {
	tMs: number;
	instr: number;
	deltaInstr: number;
	busyPct: number;
	hltPct: number;
	vgaPct: number;
	irqs: number;
	mips: number;
	topPc: string;
	topModule: string;
	topSymbol: string;
	halted: boolean;
}

export interface ProfilerFunctionHeat {
	module: string;
	symbol: string;
	addr: string;
	samples: number;
	pct: number;
}

export interface ProfilerModuleHeat {
	name: string;
	samples: number;
	pct: number;
}

export interface ProfilerHleStat {
	name: string;
	count: number;
	totalMs: number;
	maxUs: number;
}

export interface ProfilerSnapshot {
	enabled: boolean;
	recording: boolean;
	paused: boolean;
	totalInstructions: number;
	pc: string;
	mode: string;
	summary: {
		totalSamples: number;
		busyPct: number;
		hltPct: number;
		irqTotal: number;
		vgaPresents: number;
		vgaAvgMs: number;
		modulesCount: number;
		uniquePcs: number;
	};
	timeline: ProfilerTimelineSample[];
	functions: ProfilerFunctionHeat[];
	modulesHeat: ProfilerModuleHeat[];
	hle: ProfilerHleStat[];
}

export interface DebuggerDisasmLine {
	addr: string;
	bytes: string;
	text: string;
}

export interface DebuggerSnapshot {
	mode: string;
	halted: boolean;
	paused: boolean;
	hitBreakpoint: string | null;
	totalInstructions: number;
	linPc: string;
	module: string;
	symbol: string;
	regs: Record<string, string>;
	segs: Record<string, { selector: string; base: string; limit: string }>;
	flags: Record<string, boolean | number>;
	disasm: DebuggerDisasmLine[];
	memAddr: string;
	memBytes: number[];
	stack: Array<{ offset: string; addr: string; value: string }>;
	breakpoints: string[];
}

export interface DevToolsFallbackStats {
	mips: number;
	fps: number;
	totalInstructions: number;
	halted: boolean;
	convertMs: number;
	tiles: number;
	engineLabel?: string;
}

export interface DevToolsProfilerProvider {
	getFallbackStats(): DevToolsFallbackStats | null;
	getProfile?(): ProfilerSnapshot | null;
	getDebugger?(memAddr?: number): DebuggerSnapshot | null;
	setEnabled?(enabled: boolean): void;
	setRecording?(recording: boolean): void;
	reset?(): void;
	scanModules?(): void;
	togglePause?(): void;
	stepOne?(): void;
	addBreakpoint?(addr: number): void;
	removeBreakpoint?(addr: number): void;
	clearBreakpoints?(): void;
}

export interface DevToolsProfilerController {
	readonly el: HTMLElement;
	isOpen(): boolean;
	setOpen(open: boolean): void;
	toggle(): boolean;
	setTab(tab: DevToolsTab): void;
	setTheme(theme: 'dark' | 'light'): void;
	pushFallbackSample(stats: DevToolsFallbackStats): void;
	destroy(): void;
}

const HEAT_COLORS = [
	'#1a73e8',
	'#12b5cb',
	'#1e8e3e',
	'#f9ab00',
	'#fa7b17',
	'#ea4335',
	'#a142f4',
	'#e52592',
];

function heatColor(pct: number): string {
	if (pct >= 30) return '#ea4335';
	if (pct >= 15) return '#fa7b17';
	if (pct >= 6) return '#f9ab00';
	if (pct >= 2) return '#12b5cb';
	return '#1a73e8';
}

function escapeHtml(s: string): string {
	return s
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}

function parseHexAddr(raw: string): number | null {
	const cleaned = raw.trim().replace(/^0x/i, '');
	if (!/^[0-9a-fA-F]+$/.test(cleaned)) return null;
	const v = Number.parseInt(cleaned, 16);
	return Number.isFinite(v) && v >= 0 ? v >>> 0 : null;
}

export function createDevToolsProfiler(
	parent: HTMLElement,
	provider: DevToolsProfilerProvider,
	opts?: { initialOpen?: boolean; vmName?: string }
): DevToolsProfilerController {
	let open = Boolean(opts?.initialOpen);
	let activeTab: DevToolsTab = 'performance';
	let theme: 'dark' | 'light' = 'dark';
	let recording = true;
	let pollTimer = 0;
	let searchFilter = '';
	let moduleFilter = '';
	let memDumpAddr: number | undefined;
	let localBreakpoints: string[] = [];
	const fallbackTimeline: ProfilerTimelineSample[] = [];
	let fallbackStartMs = performance.now();
	let lastFallbackInstr = 0;

	const root = document.createElement('div');
	root.className = 'vb-devtools' + (open ? '' : ' vb-devtools-hidden');
	root.setAttribute('data-vb-devtools', 'true');
	// Zero native context-menu leakage inside the DevTools panel.
	root.addEventListener('contextmenu', (e) => {
		e.preventDefault();
		e.stopPropagation();
	});

	// Resize handle at the top edge
	const resizeHandle = document.createElement('div');
	resizeHandle.className = 'vb-devtools-resize-handle';
	root.appendChild(resizeHandle);
	resizeHandle.addEventListener('mousedown', (ev) => {
		ev.preventDefault();
		const startY = ev.clientY;
		const startH = root.getBoundingClientRect().height;
		const onMove = (m: MouseEvent) => {
			const nextH = Math.max(150, Math.min(window.innerHeight * 0.78, startH + (startY - m.clientY)));
			root.style.height = `${Math.round(nextH)}px`;
			drawTimeline();
		};
		const onUp = () => {
			window.removeEventListener('mousemove', onMove);
			window.removeEventListener('mouseup', onUp);
		};
		window.addEventListener('mousemove', onMove);
		window.addEventListener('mouseup', onUp);
	});

	// Header & Tab Bar
	const header = document.createElement('div');
	header.className = 'vb-devtools-header';
	header.innerHTML = `
		<div class="vb-devtools-tabs">
			<div class="vb-devtools-brand" title="vibeDOS DevTools Profiler &amp; Debugger">
				<span class="vb-devtools-brand-dot"></span>
				<span>vibeDOS DevTools</span>
			</div>
			<button class="vb-devtools-tab active" data-tab="performance" type="button">Performance</button>
			<button class="vb-devtools-tab" data-tab="heatmap" type="button">Heat Map</button>
			<button class="vb-devtools-tab" data-tab="debugger" type="button">Debugger</button>
		</div>
		<div class="vb-devtools-header-actions">
			<span class="vb-dt-pill live" data-role="status-pill">LIVE</span>
			<button class="vb-dt-btn vb-dt-btn-icon" data-action="theme" title="Toggle Dark/Light Theme" type="button"><svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="3"/><path d="M8 1.5v1.8M8 12.7v1.8M1.5 8h1.8M12.7 8h1.8M3.4 3.4l1.3 1.3M11.3 11.3l1.3 1.3M12.6 3.4l-1.3 1.3M4.7 11.3l-1.3 1.3"/></svg></button>
			<button class="vb-dt-btn vb-dt-btn-icon" data-action="close" title="Close DevTools (Shift+F12)" type="button"><svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M3.5 3.5l9 9M12.5 3.5l-9 9"/></svg></button>
		</div>
	`;
	root.appendChild(header);

	const body = document.createElement('div');
	body.className = 'vb-devtools-body';
	root.appendChild(body);

	// ---------------- PERFORMANCE PANE ----------------
	const perfPane = document.createElement('div');
	perfPane.className = 'vb-devtools-pane active';
	perfPane.setAttribute('data-pane', 'performance');
	perfPane.innerHTML = `
		<div class="vb-devtools-toolbar">
			<button class="vb-dt-btn recording" data-action="record" type="button" title="Start / Stop timeline recording">
				<span class="vb-dt-rec-dot"></span>
				<span data-role="record-label">Recording</span>
			</button>
			<button class="vb-dt-btn" data-action="clear" type="button" title="Clear recorded samples">Clear</button>
			<div class="vb-dt-sep"></div>
			<button class="vb-dt-btn" data-action="scan" type="button" title="Scan guest RAM for PE/NE DLL exports">Scan Modules</button>
			<div class="vb-dt-legend">
				<span class="vb-dt-legend-item"><span class="vb-dt-swatch" style="background:#8ab4f8"></span>MIPS</span>
				<span class="vb-dt-legend-item"><span class="vb-dt-swatch" style="background:#81c995"></span>CPU Busy</span>
				<span class="vb-dt-legend-item"><span class="vb-dt-swatch" style="background:#5f6368"></span>HLT Idle</span>
				<span class="vb-dt-legend-item"><span class="vb-dt-swatch" style="background:#fdd663"></span>VGA Present</span>
				<span class="vb-dt-legend-item"><span class="vb-dt-swatch" style="background:#f28b82"></span>IRQ</span>
			</div>
		</div>
		<div class="vb-dt-kpis">
			<div class="vb-dt-kpi"><span class="vb-dt-kpi-label">MIPS</span><span class="vb-dt-kpi-value accent" data-kpi="mips">0.0</span></div>
			<div class="vb-dt-kpi"><span class="vb-dt-kpi-label">FPS</span><span class="vb-dt-kpi-value green" data-kpi="fps">0</span></div>
			<div class="vb-dt-kpi"><span class="vb-dt-kpi-label">Busy</span><span class="vb-dt-kpi-value green" data-kpi="busy">0%</span></div>
			<div class="vb-dt-kpi"><span class="vb-dt-kpi-label">HLT</span><span class="vb-dt-kpi-value" data-kpi="hlt">0%</span></div>
			<div class="vb-dt-kpi"><span class="vb-dt-kpi-label">VGA</span><span class="vb-dt-kpi-value amber" data-kpi="vga">0.0 ms</span></div>
			<div class="vb-dt-kpi"><span class="vb-dt-kpi-label">IRQs</span><span class="vb-dt-kpi-value red" data-kpi="irqs">0</span></div>
			<div class="vb-dt-kpi"><span class="vb-dt-kpi-label">Modules</span><span class="vb-dt-kpi-value" data-kpi="mods">0</span></div>
			<div class="vb-dt-kpi"><span class="vb-dt-kpi-label">Instructions</span><span class="vb-dt-kpi-value" data-kpi="instr">0</span></div>
		</div>
		<div class="vb-dt-timeline-wrap">
			<canvas class="vb-dt-timeline-canvas"></canvas>
			<div class="vb-dt-tooltip" data-role="tooltip"></div>
		</div>
	`;
	body.appendChild(perfPane);

	// ---------------- HEAT MAP PANE ----------------
	const heatPane = document.createElement('div');
	heatPane.className = 'vb-devtools-pane';
	heatPane.setAttribute('data-pane', 'heatmap');
	heatPane.innerHTML = `
		<div class="vb-devtools-toolbar">
			<input class="vb-dt-input" data-role="hm-search" type="text" placeholder="Filter module or symbol..." style="width:200px" />
			<button class="vb-dt-btn" data-action="scan" type="button">Rescan PE/NE</button>
			<button class="vb-dt-btn" data-action="clear-filter" type="button">Reset Filter</button>
			<div class="vb-dt-sep"></div>
			<span class="vb-dt-pill" data-role="hm-total">0 samples</span>
		</div>
		<div class="vb-dt-heatmap-bar" data-role="hm-bar"></div>
		<div class="vb-dt-split">
			<div class="vb-dt-split-left">
				<div class="vb-dt-section-title">Hot Functions &amp; Symbols (CPU%)</div>
				<table class="vb-dt-table">
					<thead>
						<tr><th>Module</th><th>Symbol</th><th>Addr</th><th>Samples</th><th>CPU %</th></tr>
					</thead>
					<tbody data-role="hm-funcs"></tbody>
				</table>
			</div>
			<div class="vb-dt-split-right">
				<div class="vb-dt-section-title">Modules / DLLs</div>
				<table class="vb-dt-table">
					<thead><tr><th>Module</th><th>CPU %</th></tr></thead>
					<tbody data-role="hm-mods"></tbody>
				</table>
				<div class="vb-dt-section-title" style="margin-top:4px">HLE Call Tracker</div>
				<table class="vb-dt-table">
					<thead><tr><th>Export</th><th>Calls</th><th>Total ms</th></tr></thead>
					<tbody data-role="hm-hle"></tbody>
				</table>
			</div>
		</div>
	`;
	body.appendChild(heatPane);

	// ---------------- DEBUGGER PANE ----------------
	const dbgPane = document.createElement('div');
	dbgPane.className = 'vb-devtools-pane';
	dbgPane.setAttribute('data-pane', 'debugger');
	dbgPane.innerHTML = `
		<div class="vb-devtools-toolbar">
			<button class="vb-dt-btn" data-action="pause" type="button" data-role="pause-btn">Pause</button>
			<button class="vb-dt-btn" data-action="step" type="button" title="Single-step 1 instruction">Step Into</button>
			<div class="vb-dt-sep"></div>
			<input class="vb-dt-input" data-role="bp-input" type="text" placeholder="BP addr (0x401000)" style="width:130px" />
			<button class="vb-dt-btn" data-action="add-bp" type="button">+ BP</button>
			<button class="vb-dt-btn" data-action="clear-bp" type="button">Clear BPs</button>
			<div data-role="bp-chips" style="display:flex;gap:4px;align-items:center"></div>
			<div class="vb-dt-sep"></div>
			<input class="vb-dt-input" data-role="mem-input" type="text" placeholder="Hex addr" style="width:105px" />
			<button class="vb-dt-btn" data-action="jump-eip" type="button">CS:EIP</button>
			<button class="vb-dt-btn" data-action="jump-esp" type="button">SS:ESP</button>
		</div>
		<div class="vb-dt-split">
			<div class="vb-dt-split-left">
				<div class="vb-dt-section-title" data-role="disasm-title">Disassembly</div>
				<div data-role="disasm-body"></div>
			</div>
			<div class="vb-dt-split-right">
				<div class="vb-dt-section-title">Registers &amp; Control (CR0/CR2/CR3/CR4)</div>
				<div class="vb-dt-reg-grid" data-role="reg-grid"></div>
				<div class="vb-dt-section-title">EFLAGS</div>
				<div class="vb-dt-flags" data-role="flag-pills"></div>
				<div class="vb-dt-section-title">Memory Hex Dump</div>
				<div class="vb-dt-hexdump" data-role="hexdump"></div>
				<div class="vb-dt-section-title">Stack (SS:ESP)</div>
				<div class="vb-dt-hexdump" data-role="stack-dump"></div>
			</div>
		</div>
	`;
	body.appendChild(dbgPane);

	const canvas = perfPane.querySelector<HTMLCanvasElement>('.vb-dt-timeline-canvas')!;
	const tooltip = perfPane.querySelector<HTMLElement>('[data-role="tooltip"]')!;
	const statusPill = header.querySelector<HTMLElement>('[data-role="status-pill"]')!;
	const recordBtn = perfPane.querySelector<HTMLButtonElement>('[data-action="record"]')!;
	const recordLabel = perfPane.querySelector<HTMLElement>('[data-role="record-label"]')!;
	const pauseBtn = dbgPane.querySelector<HTMLButtonElement>('[data-role="pause-btn"]')!;

	let lastTimeline: ProfilerTimelineSample[] = [];
	let lastDbg: DebuggerSnapshot | null = null;
	let hoverIdx = -1;

	function getActiveTimeline(): ProfilerTimelineSample[] {
		const prof = provider.getProfile?.();
		if (prof && prof.timeline.length > 0) {
			return prof.timeline;
		}
		return fallbackTimeline;
	}

	function drawTimeline(): void {
		if (!open || activeTab !== 'performance') return;
		const rect = canvas.parentElement?.getBoundingClientRect();
		if (!rect || rect.width < 20 || rect.height < 20) return;
		const dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
		const w = Math.floor(rect.width);
		const h = Math.floor(rect.height);
		if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
			canvas.width = w * dpr;
			canvas.height = h * dpr;
		}
		const ctx = canvas.getContext('2d');
		if (!ctx) return;
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

		const isLight = theme === 'light';
		ctx.fillStyle = isLight ? '#ffffff' : '#202124';
		ctx.fillRect(0, 0, w, h);

		const data = getActiveTimeline();
		lastTimeline = data;

		// Grid lines
		ctx.strokeStyle = isLight ? '#e8eaed' : '#2d3033';
		ctx.lineWidth = 1;
		for (let i = 1; i <= 3; i++) {
			const y = Math.round((h * i) / 4) + 0.5;
			ctx.beginPath();
			ctx.moveTo(0, y);
			ctx.lineTo(w, y);
			ctx.stroke();
		}

		if (data.length === 0) {
			ctx.fillStyle = isLight ? '#80868b' : '#9aa0a6';
			ctx.font = '11px Segoe UI, system-ui, sans-serif';
			ctx.textAlign = 'center';
			ctx.fillText('Recording timeline samples... interact with the VM to capture activity.', w / 2, h / 2);
			return;
		}

		const topH = Math.floor(h * 0.56);
		const botY = topH + 8;
		const botH = Math.max(24, h - botY - 14);
		const barW = Math.max(2, w / Math.max(1, data.length));

		// Bottom waterfall: CPU Busy / HLT / VGA stacked bars + IRQ markers
		for (let i = 0; i < data.length; i++) {
			const s = data[i];
			const x = (i / Math.max(1, data.length)) * w;
			const total = Math.max(1, s.busyPct + s.hltPct + s.vgaPct);
			const busyH = (s.busyPct / total) * botH;
			const vgaH = (s.vgaPct / total) * botH;
			const hltH = Math.max(0, botH - busyH - vgaH);

			ctx.fillStyle = isLight ? '#34a853' : '#81c995';
			ctx.fillRect(x, botY + botH - busyH, Math.ceil(barW), busyH);
			if (vgaH > 0.5) {
				ctx.fillStyle = isLight ? '#fbbc04' : '#fdd663';
				ctx.fillRect(x, botY + botH - busyH - vgaH, Math.ceil(barW), vgaH);
			}
			if (hltH > 0.5) {
				ctx.fillStyle = isLight ? '#dadce0' : '#4a4e54';
				ctx.fillRect(x, botY, Math.ceil(barW), hltH);
			}
			if (s.irqs > 0) {
				ctx.fillStyle = '#f28b82';
				ctx.fillRect(x, botY + botH + 2, Math.max(2, Math.ceil(barW * 0.7)), 4);
			}
		}

		// Top sparkline: MIPS
		let maxMips = 1;
		for (const s of data) {
			if (s.mips > maxMips) maxMips = s.mips;
		}
		maxMips *= 1.15;

		ctx.beginPath();
		for (let i = 0; i < data.length; i++) {
			const x = (i / Math.max(1, data.length - 1)) * w;
			const y = topH - (data[i].mips / maxMips) * (topH - 12) - 2;
			if (i === 0) ctx.moveTo(x, y);
			else ctx.lineTo(x, y);
		}
		ctx.strokeStyle = isLight ? '#1a73e8' : '#8ab4f8';
		ctx.lineWidth = 1.75;
		ctx.stroke();

		ctx.lineTo(w, topH);
		ctx.lineTo(0, topH);
		ctx.closePath();
		ctx.fillStyle = isLight ? 'rgba(26,115,232,0.12)' : 'rgba(138,180,248,0.14)';
		ctx.fill();

		// Peak MIPS label
		ctx.fillStyle = isLight ? '#5f6368' : '#9aa0a6';
		ctx.font = '10px ui-monospace, Menlo, Consolas, monospace';
		ctx.textAlign = 'left';
		ctx.fillText(`Peak ${maxMips.toFixed(1)} MIPS`, 6, 12);

		// Hover crosshair
		if (hoverIdx >= 0 && hoverIdx < data.length) {
			const hx = (hoverIdx / Math.max(1, data.length)) * w + barW * 0.5;
			ctx.strokeStyle = isLight ? 'rgba(0,0,0,0.35)' : 'rgba(255,255,255,0.45)';
			ctx.lineWidth = 1;
			ctx.beginPath();
			ctx.moveTo(hx, 0);
			ctx.lineTo(hx, h);
			ctx.stroke();
		}
	}

	canvas.addEventListener('mousemove', (e) => {
		if (lastTimeline.length === 0) {
			tooltip.style.display = 'none';
			return;
		}
		const rect = canvas.getBoundingClientRect();
		const relX = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
		hoverIdx = Math.min(lastTimeline.length - 1, Math.floor(relX * lastTimeline.length));
		const s = lastTimeline[hoverIdx];
		tooltip.innerHTML =
			`<div><b>${(s.tMs / 1000).toFixed(2)}s</b> | <b>${s.mips.toFixed(2)} MIPS</b></div>` +
			`<div>Busy: ${s.busyPct.toFixed(0)}% | HLT: ${s.hltPct.toFixed(0)}% | VGA: ${s.vgaPct.toFixed(0)}%</div>` +
			`<div>IRQs: ${s.irqs} | ${escapeHtml(s.topSymbol || s.topPc)}</div>`;
		tooltip.style.display = 'block';
		const tx = Math.min(rect.width - 190, Math.max(6, e.clientX - rect.left + 12));
		tooltip.style.left = `${tx}px`;
		tooltip.style.top = '8px';
		drawTimeline();
	});
	canvas.addEventListener('mouseleave', () => {
		hoverIdx = -1;
		tooltip.style.display = 'none';
		drawTimeline();
	});

	function renderHeatMap(prof: ProfilerSnapshot | null): void {
		const barEl = heatPane.querySelector<HTMLElement>('[data-role="hm-bar"]')!;
		const funcsEl = heatPane.querySelector<HTMLElement>('[data-role="hm-funcs"]')!;
		const modsEl = heatPane.querySelector<HTMLElement>('[data-role="hm-mods"]')!;
		const hleEl = heatPane.querySelector<HTMLElement>('[data-role="hm-hle"]')!;
		const totalEl = heatPane.querySelector<HTMLElement>('[data-role="hm-total"]')!;

		if (!prof || prof.functions.length === 0) {
			totalEl.textContent = '0 samples';
			barEl.innerHTML = '<div style="padding:5px 8px;color:var(--dt-text-muted);font-size:10.5px">Waiting for PC samples from guest CPU...</div>';
			funcsEl.innerHTML = '<tr><td colspan="5" class="vb-dt-empty">Enable Recording on the Performance tab or click Rescan PE/NE to collect heat map data.</td></tr>';
			modsEl.innerHTML = '<tr><td colspan="2" class="vb-dt-empty">No modules sampled yet.</td></tr>';
			hleEl.innerHTML = '<tr><td colspan="3" class="vb-dt-empty">No HLE calls recorded.</td></tr>';
			return;
		}

		totalEl.textContent = `${prof.summary.totalSamples.toLocaleString()} samples`;

		// Top treemap/heatbar
		barEl.innerHTML = prof.modulesHeat
			.slice(0, 8)
			.map((m, idx) => {
				const w = Math.max(4, m.pct);
				const color = HEAT_COLORS[idx % HEAT_COLORS.length];
				return `<div class="vb-dt-hm-seg" style="width:${w}%;background:${color}" data-mod="${escapeHtml(m.name)}" title="${escapeHtml(m.name)}: ${m.pct.toFixed(1)}%">${m.pct >= 10 ? `${escapeHtml(m.name)} ${m.pct.toFixed(0)}%` : ''}</div>`;
			})
			.join('');
		barEl.querySelectorAll<HTMLElement>('.vb-dt-hm-seg').forEach((seg) => {
			seg.addEventListener('click', () => {
				moduleFilter = seg.dataset.mod || '';
				const inp = heatPane.querySelector<HTMLInputElement>('[data-role="hm-search"]');
				if (inp) inp.value = moduleFilter;
				searchFilter = moduleFilter.toLowerCase();
				renderHeatMap(prof);
			});
		});

		const filtered = prof.functions.filter((f) => {
			if (!searchFilter) return true;
			return (
				f.module.toLowerCase().includes(searchFilter) ||
				f.symbol.toLowerCase().includes(searchFilter) ||
				f.addr.toLowerCase().includes(searchFilter)
			);
		});

		funcsEl.innerHTML = filtered
			.slice(0, 60)
			.map((f) => {
				const c = heatColor(f.pct);
				return `<tr>
					<td>${escapeHtml(f.module)}</td>
					<td style="color:var(--dt-accent)">${escapeHtml(f.symbol)}</td>
					<td class="vb-dt-addr">${escapeHtml(f.addr)}</td>
					<td>${f.samples.toLocaleString()}</td>
					<td class="vb-dt-heat-cell"><span class="vb-dt-heat-bg" style="width:${Math.min(100, f.pct)}%;background:${c}"></span><span class="vb-dt-heat-val">${f.pct.toFixed(2)}%</span></td>
				</tr>`;
			})
			.join('');

		modsEl.innerHTML = prof.modulesHeat
			.slice(0, 24)
			.map((m) => `<tr><td>${escapeHtml(m.name)}</td><td class="vb-dt-heat-cell"><span class="vb-dt-heat-bg" style="width:${Math.min(100, m.pct)}%;background:${heatColor(m.pct)}"></span><span class="vb-dt-heat-val">${m.pct.toFixed(1)}%</span></td></tr>`)
			.join('');

		hleEl.innerHTML =
			prof.hle.length > 0
				? prof.hle
						.slice(0, 24)
						.map((h) => `<tr><td>${escapeHtml(h.name)}</td><td>${h.count}</td><td>${h.totalMs.toFixed(2)}</td></tr>`)
						.join('')
				: '<tr><td colspan="3" class="vb-dt-empty">No HLE calls recorded yet.</td></tr>';
	}

	function renderDebugger(dbg: DebuggerSnapshot | null): void {
		lastDbg = dbg;
		const disasmTitle = dbgPane.querySelector<HTMLElement>('[data-role="disasm-title"]')!;
		const disasmBody = dbgPane.querySelector<HTMLElement>('[data-role="disasm-body"]')!;
		const regGrid = dbgPane.querySelector<HTMLElement>('[data-role="reg-grid"]')!;
		const flagPills = dbgPane.querySelector<HTMLElement>('[data-role="flag-pills"]')!;
		const hexDump = dbgPane.querySelector<HTMLElement>('[data-role="hexdump"]')!;
		const stackDump = dbgPane.querySelector<HTMLElement>('[data-role="stack-dump"]')!;
		const bpChips = dbgPane.querySelector<HTMLElement>('[data-role="bp-chips"]')!;

		const bps = dbg ? dbg.breakpoints : localBreakpoints;
		bpChips.innerHTML = bps
			.map(
				(bp) =>
					`<span class="vb-dt-bp-chip">${escapeHtml(bp)}<button type="button" data-del-bp="${escapeHtml(bp)}" title="Remove breakpoint"><svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M3.5 3.5l9 9M12.5 3.5l-9 9"/></svg></button></span>`
			)
			.join('');
		bpChips.querySelectorAll<HTMLButtonElement>('[data-del-bp]').forEach((btn) => {
			btn.addEventListener('click', () => {
				const addr = parseHexAddr(btn.dataset.delBp || '');
				if (addr !== null) {
					provider.removeBreakpoint?.(addr);
					localBreakpoints = localBreakpoints.filter((b) => b !== btn.dataset.delBp);
					refresh();
				}
			});
		});

		if (!dbg) {
			disasmTitle.textContent = 'Disassembly (connecting to CPU snapshot...)';
			disasmBody.innerHTML = '<div class="vb-dt-empty">Live register &amp; disassembly view requires the Rust vibeDOS engine.</div>';
			regGrid.innerHTML = '';
			flagPills.innerHTML = '';
			hexDump.textContent = '';
			stackDump.textContent = '';
			return;
		}

		pauseBtn.textContent = dbg.paused ? 'Resume' : 'Pause';
		pauseBtn.classList.toggle('active', dbg.paused);
		statusPill.textContent = dbg.paused ? 'PAUSED' : dbg.halted ? 'HLT' : 'LIVE';
		statusPill.className = 'vb-dt-pill ' + (dbg.paused ? 'paused' : 'live');

		disasmTitle.textContent = `Disassembly (${dbg.mode}) | ${dbg.module} :: ${dbg.symbol}${dbg.hitBreakpoint ? ` [HIT BP ${dbg.hitBreakpoint}]` : ''}`;
		const bpSet = new Set(dbg.breakpoints.map((b) => b.toLowerCase()));
		disasmBody.innerHTML = dbg.disasm
			.map((line) => {
				const isCur = line.addr.toLowerCase() === dbg.linPc.toLowerCase();
				const hasBp = bpSet.has(line.addr.toLowerCase());
				return `<div class="vb-dt-disasm-row${isCur ? ' current' : ''}" data-bp-addr="${escapeHtml(line.addr)}">
					<span class="vb-dt-bp-gutter">${hasBp ? '<span class="vb-dt-bp-dot"></span>' : ''}</span>
					<span class="vb-dt-addr">${escapeHtml(line.addr)}</span>
					<span class="vb-dt-bytes">${escapeHtml(line.bytes)}</span>
					<span class="vb-dt-insn">${escapeHtml(line.text)}</span>
				</div>`;
			})
			.join('');
		disasmBody.querySelectorAll<HTMLElement>('.vb-dt-disasm-row').forEach((row) => {
			row.addEventListener('click', () => {
				const addrStr = row.dataset.bpAddr || '';
				const addr = parseHexAddr(addrStr);
				if (addr === null) return;
				if (bpSet.has(addrStr.toLowerCase())) {
					provider.removeBreakpoint?.(addr);
				} else {
					provider.addBreakpoint?.(addr);
				}
				refresh();
			});
		});

		const regOrder = ['eax', 'ebx', 'ecx', 'edx', 'esi', 'edi', 'ebp', 'esp', 'eip', 'eflags', 'cr0', 'cr2', 'cr3', 'cr4'];
		regGrid.innerHTML = regOrder
			.filter((k) => dbg.regs[k] !== undefined)
			.map(
				(k) =>
					`<div class="vb-dt-reg-item"><span class="vb-dt-reg-name">${k.toUpperCase()}</span><span class="vb-dt-reg-val">${escapeHtml(dbg.regs[k])}</span></div>`
			)
			.join('');

		flagPills.innerHTML = Object.entries(dbg.flags)
			.map(([k, v]) => {
				if (typeof v === 'number') {
					return `<span class="vb-dt-flag on">${k}=${v}</span>`;
				}
				return `<span class="vb-dt-flag${v ? ' on' : ''}">${k}</span>`;
			})
			.join('');

		// Format 16-byte rows hex + ASCII dump
		const base = parseHexAddr(dbg.memAddr) ?? 0;
		const lines: string[] = [];
		for (let i = 0; i < dbg.memBytes.length; i += 16) {
			const slice = dbg.memBytes.slice(i, i + 16);
			const addrHex = ((base + i) >>> 0).toString(16).padStart(8, '0');
			const bytesHex = slice.map((b) => b.toString(16).padStart(2, '0')).join(' ').padEnd(47, ' ');
			const ascii = slice.map((b) => (b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '.')).join('');
			lines.push(`${addrHex}  ${bytesHex}  ${ascii}`);
		}
		hexDump.textContent = lines.join('\n') || '(unreadable address)';

		stackDump.textContent = dbg.stack
			.map((s) => `${s.offset}  ${s.addr}  ${s.value}`)
			.join('\n');
	}

	function updateKpis(fb: DevToolsFallbackStats | null, prof: ProfilerSnapshot | null): void {
		const set = (k: string, v: string) => {
			const el = perfPane.querySelector<HTMLElement>(`[data-kpi="${k}"]`);
			if (el) el.textContent = v;
		};
		const lastSample = prof?.timeline[prof.timeline.length - 1] ?? fallbackTimeline[fallbackTimeline.length - 1];
		set('mips', (fb?.mips ?? lastSample?.mips ?? 0).toFixed(2));
		set('fps', String(Math.round(fb?.fps ?? 0)));
		set('busy', `${(prof?.summary.busyPct ?? lastSample?.busyPct ?? 0).toFixed(0)}%`);
		set('hlt', `${(prof?.summary.hltPct ?? lastSample?.hltPct ?? 0).toFixed(0)}%`);
		set('vga', `${(prof?.summary.vgaAvgMs ?? fb?.convertMs ?? 0).toFixed(2)} ms`);
		set('irqs', String(prof?.summary.irqTotal ?? 0));
		set('mods', String(prof?.summary.modulesCount ?? 0));
		set('instr', (prof?.totalInstructions ?? fb?.totalInstructions ?? 0).toLocaleString());
	}

	function refresh(): void {
		if (!open) return;
		const fb = provider.getFallbackStats();
		if (fb && recording) {
			const tMs = performance.now() - fallbackStartMs;
			const deltaInstr = Math.max(0, fb.totalInstructions - lastFallbackInstr);
			lastFallbackInstr = fb.totalInstructions;
			fallbackTimeline.push({
				tMs,
				instr: fb.totalInstructions,
				deltaInstr,
				busyPct: fb.halted ? 10 : 88,
				hltPct: fb.halted ? 88 : 8,
				vgaPct: Math.min(25, fb.convertMs * 4),
				irqs: fb.halted ? 1 : 0,
				mips: fb.mips,
				topPc: '0x0',
				topModule: fb.engineLabel || 'vibeDOS',
				topSymbol: fb.halted ? 'HLT idle loop' : 'guest execution',
				halted: fb.halted,
			});
			if (fallbackTimeline.length > 180) fallbackTimeline.shift();
		}
		const prof = provider.getProfile?.() ?? null;
		updateKpis(fb, prof);
		if (activeTab === 'performance') {
			drawTimeline();
		} else if (activeTab === 'heatmap') {
			renderHeatMap(prof);
		} else if (activeTab === 'debugger') {
			renderDebugger(provider.getDebugger?.(memDumpAddr) ?? null);
		}
	}

	function setTab(tab: DevToolsTab): void {
		activeTab = tab;
		header.querySelectorAll<HTMLButtonElement>('.vb-devtools-tab').forEach((b) => {
			b.classList.toggle('active', b.dataset.tab === tab);
		});
		body.querySelectorAll<HTMLElement>('.vb-devtools-pane').forEach((p) => {
			p.classList.toggle('active', p.dataset.pane === tab);
		});
		refresh();
	}

	function setOpen(next: boolean): void {
		open = next;
		root.classList.toggle('vb-devtools-hidden', !open);
		provider.setEnabled?.(open);
		if (open) {
			provider.setRecording?.(recording);
			if (!pollTimer) {
				pollTimer = window.setInterval(refresh, 250);
			}
			refresh();
		} else {
			if (pollTimer) {
				window.clearInterval(pollTimer);
				pollTimer = 0;
			}
		}
	}

	// Wire tab buttons & actions
	header.querySelectorAll<HTMLButtonElement>('.vb-devtools-tab').forEach((b) => {
		b.addEventListener('click', () => setTab((b.dataset.tab as DevToolsTab) || 'performance'));
	});
	header.querySelector('[data-action="theme"]')?.addEventListener('click', () => {
		theme = theme === 'dark' ? 'light' : 'dark';
		root.classList.toggle('vb-devtools-light', theme === 'light');
		drawTimeline();
	});
	header.querySelector('[data-action="close"]')?.addEventListener('click', () => setOpen(false));

	recordBtn.addEventListener('click', () => {
		recording = !recording;
		recordBtn.classList.toggle('recording', recording);
		recordLabel.textContent = recording ? 'Recording' : 'Record';
		provider.setRecording?.(recording);
	});
	perfPane.querySelector('[data-action="clear"]')?.addEventListener('click', () => {
		fallbackTimeline.length = 0;
		fallbackStartMs = performance.now();
		provider.reset?.();
		refresh();
	});
	root.querySelectorAll('[data-action="scan"]').forEach((btn) => {
		btn.addEventListener('click', () => {
			provider.scanModules?.();
			refresh();
		});
	});
	heatPane.querySelector<HTMLInputElement>('[data-role="hm-search"]')?.addEventListener('input', (e) => {
		searchFilter = ((e.target as HTMLInputElement).value || '').toLowerCase();
		renderHeatMap(provider.getProfile?.() ?? null);
	});
	heatPane.querySelector('[data-action="clear-filter"]')?.addEventListener('click', () => {
		searchFilter = '';
		moduleFilter = '';
		const inp = heatPane.querySelector<HTMLInputElement>('[data-role="hm-search"]');
		if (inp) inp.value = '';
		renderHeatMap(provider.getProfile?.() ?? null);
	});

	pauseBtn.addEventListener('click', () => {
		provider.togglePause?.();
		refresh();
	});
	dbgPane.querySelector('[data-action="step"]')?.addEventListener('click', () => {
		provider.stepOne?.();
		refresh();
	});
	dbgPane.querySelector('[data-action="add-bp"]')?.addEventListener('click', () => {
		const inp = dbgPane.querySelector<HTMLInputElement>('[data-role="bp-input"]');
		const addr = parseHexAddr(inp?.value || '');
		if (addr !== null) {
			provider.addBreakpoint?.(addr);
			const norm = `0x${addr.toString(16)}`;
			if (!localBreakpoints.includes(norm)) localBreakpoints.push(norm);
			if (inp) inp.value = '';
			refresh();
		}
	});
	dbgPane.querySelector('[data-action="clear-bp"]')?.addEventListener('click', () => {
		localBreakpoints = [];
		provider.clearBreakpoints?.();
		refresh();
	});
	dbgPane.querySelector('[data-action="jump-eip"]')?.addEventListener('click', () => {
		memDumpAddr = undefined;
		refresh();
	});
	dbgPane.querySelector('[data-action="jump-esp"]')?.addEventListener('click', () => {
		if (lastDbg?.segs.ss && lastDbg?.regs.esp) {
			const base = parseHexAddr(lastDbg.segs.ss.base) ?? 0;
			const esp = parseHexAddr(lastDbg.regs.esp) ?? 0;
			memDumpAddr = (base + esp) >>> 0;
			refresh();
		}
	});
	dbgPane.querySelector<HTMLInputElement>('[data-role="mem-input"]')?.addEventListener('keydown', (e) => {
		if (e.key === 'Enter') {
			const addr = parseHexAddr((e.target as HTMLInputElement).value);
			if (addr !== null) {
				memDumpAddr = addr;
				refresh();
			}
		}
	});

	parent.appendChild(root);
	if (open) {
		setOpen(true);
	}

	return {
		el: root,
		isOpen: () => open,
		setOpen,
		toggle: () => {
			setOpen(!open);
			return open;
		},
		setTab,
		setTheme: (next: 'dark' | 'light') => {
			theme = next;
			root.classList.toggle('vb-devtools-light', theme === 'light');
			drawTimeline();
		},
		pushFallbackSample: (stats: DevToolsFallbackStats) => {
			if (!open || !recording) return;
			const tMs = performance.now() - fallbackStartMs;
			const deltaInstr = Math.max(0, stats.totalInstructions - lastFallbackInstr);
			lastFallbackInstr = stats.totalInstructions;
			fallbackTimeline.push({
				tMs,
				instr: stats.totalInstructions,
				deltaInstr,
				busyPct: stats.halted ? 10 : 88,
				hltPct: stats.halted ? 88 : 8,
				vgaPct: Math.min(25, stats.convertMs * 4),
				irqs: stats.halted ? 1 : 0,
				mips: stats.mips,
				topPc: '0x0',
				topModule: stats.engineLabel || 'vibeDOS',
				topSymbol: stats.halted ? 'HLT idle loop' : 'guest execution',
				halted: stats.halted,
			});
			if (fallbackTimeline.length > 180) fallbackTimeline.shift();
		},
		destroy: () => {
			if (pollTimer) {
				window.clearInterval(pollTimer);
				pollTimer = 0;
			}
			try {
				provider.setEnabled?.(false);
			} catch {
				// Ignore teardown errors when the VM session is already closed or shimmed.
			}
			root.remove();
		},
	};
}
