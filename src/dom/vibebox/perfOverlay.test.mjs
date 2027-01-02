import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const {
	PerfHistoryRing,
	buildSparklineSvgPath,
	computeConsumerBlocks,
	createPerfOverlay,
} = await import('./perfOverlay.ts');

// Minimal DOM shim for testing createPerfOverlay in Node without external dependencies.
class FakeClassList {
	constructor(el) {
		this.el = el;
		this.set = new Set();
	}
	syncFromString(str) {
		this.set = new Set(String(str || '').split(/\s+/).filter(Boolean));
	}
	toString() {
		return [...this.set].join(' ');
	}
	add(...names) {
		for (const n of names) if (n) this.set.add(n);
	}
	remove(...names) {
		for (const n of names) this.set.delete(n);
	}
	toggle(name, force) {
		if (force === undefined) {
			if (this.set.has(name)) {
				this.set.delete(name);
				return false;
			}
			this.set.add(name);
			return true;
		}
		if (force) this.set.add(name);
		else this.set.delete(name);
		return Boolean(force);
	}
	contains(name) {
		return this.set.has(name);
	}
}

class FakeElement {
	constructor(tagName) {
		this.tagName = String(tagName).toUpperCase();
		this.children = [];
		this.parentNode = null;
		this.attributes = new Map();
		this.dataset = {};
		this.style = {};
		this.hidden = false;
		this.title = '';
		this.type = '';
		this.textContent = '';
		this.listeners = new Map();
		this.classList = new FakeClassList(this);
	}
	get className() {
		return this.classList.toString();
	}
	set className(val) {
		this.classList.syncFromString(val);
	}
	appendChild(child) {
		if (child.parentNode) child.remove();
		child.parentNode = this;
		this.children.push(child);
		return child;
	}
	append(...nodes) {
		for (const n of nodes) this.appendChild(n);
	}
	replaceChildren(...nodes) {
		for (const c of this.children) c.parentNode = null;
		this.children = [];
		for (const n of nodes) this.appendChild(n);
	}
	remove() {
		if (!this.parentNode) return;
		const idx = this.parentNode.children.indexOf(this);
		if (idx >= 0) this.parentNode.children.splice(idx, 1);
		this.parentNode = null;
	}
	setAttribute(k, v) {
		this.attributes.set(k, String(v));
		if (k === 'class') this.className = String(v);
	}
	getAttribute(k) {
		return this.attributes.has(k) ? this.attributes.get(k) : null;
	}
	addEventListener(type, fn) {
		if (!this.listeners.has(type)) this.listeners.set(type, []);
		this.listeners.get(type).push(fn);
	}
	click() {
		const ev = { stopPropagation() {}, preventDefault() {} };
		for (const fn of this.listeners.get('click') ?? []) fn(ev);
	}
	querySelectorAll(cls) {
		const wanted = cls.startsWith('.') ? cls.slice(1) : cls;
		const out = [];
		const walk = (node) => {
			for (const c of node.children) {
				if (c.classList.contains(wanted)) out.push(c);
				walk(c);
			}
		};
		walk(this);
		return out;
	}
	querySelector(cls) {
		return this.querySelectorAll(cls)[0] ?? null;
	}
}

function installFakeDom() {
	const prevDoc = globalThis.document;
	const prevStorage = globalThis.localStorage;
	const store = new Map();
	globalThis.document = {
		createElement: (tag) => new FakeElement(tag),
		createElementNS: (_ns, tag) => new FakeElement(tag),
	};
	globalThis.localStorage = {
		getItem: (k) => (store.has(k) ? store.get(k) : null),
		setItem: (k, v) => store.set(k, String(v)),
		removeItem: (k) => store.delete(k),
	};
	return () => {
		globalThis.document = prevDoc;
		globalThis.localStorage = prevStorage;
	};
}

function makeSample(i) {
	return {
		at: i * 500,
		cpuPct: (i * 7) % 100,
		mips: 10 + (i % 15),
		hostFps: 60,
		guestFps: 58,
		frameMs: 4.2,
		guestRamMb: 256,
		jsHeapMb: 92 + (i % 10),
		diskOpsPerSec: 12,
		diskReadsPerSec: 8,
		diskWritesPerSec: 4,
		netPktsPerSec: 20,
		netBytesPerSec: 24576,
		relayLatencyMs: 18,
	};
}

test('PerfHistoryRing retains up to capacity samples in FIFO order', () => {
	const ring = new PerfHistoryRing(90);
	assert.equal(ring.capacity, 90);
	assert.equal(ring.length, 0);
	assert.equal(ring.latest(), null);

	for (let i = 0; i < 120; i++) {
		ring.push(makeSample(i));
	}
	assert.equal(ring.length, 90);
	assert.equal(ring.values()[0].at, 30 * 500);
	assert.equal(ring.latest().at, 119 * 500);

	ring.clear();
	assert.equal(ring.length, 0);
	assert.equal(ring.latest(), null);
});

test('buildSparklineSvgPath produces valid SVG line and area paths', () => {
	const empty = buildSparklineSvgPath([], 200, 50);
	assert.equal(empty.linePath, '');
	assert.equal(empty.areaPath, '');

	const single = buildSparklineSvgPath([50], 200, 50, 100);
	assert.match(single.linePath, /^M0,[\d.]+ L200\.0,[\d.]+$/);
	assert.match(single.areaPath, /L200\.0,50\.0 L0,50\.0 Z$/);

	const multi = buildSparklineSvgPath([0, 50, 100], 200, 50, 100);
	assert.ok(multi.linePath.startsWith('M0.0,'));
	assert.ok(multi.linePath.includes('L100.0,'));
	assert.ok(multi.linePath.includes('L200.0,3.0'));
	assert.ok(multi.areaPath.endsWith('L200.0,50.0 L0.0,50.0 Z'));
});

test('computeConsumerBlocks computes proportional shares, delta CPU, thread blocks, and tail grouping', () => {
	const processes = [
		{ pid: 0, imageName: 'System Idle Process', workingSetBytes: 28 * 1024, cpuMs: 90000, threadCount: 1 },
		{ pid: 4, imageName: 'System', workingSetBytes: 4 * 1024 * 1024, cpuMs: 1200, threadCount: 32 },
		{ pid: 1024, imageName: 'explorer.exe', windowTitle: 'Desktop', workingSetBytes: 24 * 1024 * 1024, cpuMs: 2500, threadCount: 14 },
		{ pid: 1200, imageName: 'quake.exe', windowTitle: 'Quake', workingSetBytes: 64 * 1024 * 1024, cpuMs: 4200, threadCount: 6 },
		{ pid: 1204, imageName: 'notepad.exe', windowTitle: 'Notes', workingSetBytes: 8 * 1024 * 1024, cpuMs: 300, threadCount: 2 },
		{ pid: 1208, imageName: 'cmd.exe', windowTitle: 'Command Prompt', workingSetBytes: 5 * 1024 * 1024, cpuMs: 220, threadCount: 2 },
		{ pid: 1212, imageName: 'svchost.exe', workingSetBytes: 16 * 1024 * 1024, cpuMs: 600, threadCount: 18 },
		{ pid: 1216, imageName: 'csrss.exe', workingSetBytes: 6 * 1024 * 1024, cpuMs: 400, threadCount: 10 },
		{ pid: 1220, imageName: 'lsass.exe', workingSetBytes: 7 * 1024 * 1024, cpuMs: 350, threadCount: 9 },
	];
	const prevCpu = new Map([
		[4, 1180],
		[1024, 2440],
		[1200, 3950], // 250 ms over 500 ms -> 50% CPU
		[1204, 295],
		[1208, 215],
		[1212, 590],
		[1216, 395],
		[1220, 348],
	]);
	const snap = computeConsumerBlocks({
		counters: {
			hostFps: 60,
			guestFrames: 120,
			instructions: 10_000_000,
			engineLabel: 'vibeBox Rust',
			guestRamMb: 256,
			vramMb: 32,
			cpuCount: 2,
			diskReads: 40,
			diskWrites: 10,
			audioActive: true,
			processes,
		},
		sample: makeSample(5),
		dtSec: 0.5,
		prevProcessCpuMs: prevCpu,
	});

	// System Idle Process is excluded from active consumer blocks
	assert.equal(snap.items.some((item) => item.name === 'System Idle Process'), false);

	// quake.exe should show 50% CPU from its 250ms delta over 500ms
	const quake = snap.items.find((item) => item.name === 'quake.exe');
	assert.ok(quake);
	assert.equal(Math.round(quake.cpuPct), 50);
	assert.equal(quake.pid, 1200);
	assert.ok(quake.threadBlocks.length > 0);
	assert.ok(quake.threadBlocks.includes('active'));

	// Proportional shares across all segments sum to 100%
	const sumShares = snap.segments.reduce((acc, seg) => acc + seg.sharePct, 0);
	assert.ok(Math.abs(sumShares - 100) < 0.01, `expected shares to sum to 100, got ${sumShares}`);

	// Tail grouping kicks in when > 8 consumers exist (7 named + 1 Other)
	assert.equal(snap.segments.length, 8);
	assert.equal(snap.segments[7].id, 'other');
});

test('createPerfOverlay toggles cleanly, switches VirtualBox tabs, updates SVG graphs and EXE blocks', () => {
	const restore = installFakeDom();
	try {
		const host = new FakeElement('div');
		let frame = 0;
		let instr = 0;
		let cpuMs = 1000;
		let pauseClicks = 0;

		const overlay = createPerfOverlay(
			host,
			() => {
				frame += 30;
				instr += 8_000_000;
				cpuMs += 150;
				return {
					hostFps: 60,
					guestFrames: frame,
					instructions: instr,
					vmName: 'Windows XP',
					engineLabel: 'vibeBox Rust',
					guestRamMb: 512,
					vramMb: 32,
					cpuCount: 2,
					renderTimeMs: 3.4,
					diskReads: frame,
					diskWrites: Math.floor(frame / 2),
					net: {
						framesFromGuest: frame,
						framesToGuest: frame,
						bytesFromGuest: frame * 512,
						bytesToGuest: frame * 1024,
						tcpActive: 3,
						relayLatencyMs: 24,
					},
					processes: [
						{ pid: 1024, imageName: 'explorer.exe', windowTitle: 'Desktop', workingSetBytes: 22 * 1024 * 1024, cpuMs, threadCount: 14 },
						{ pid: 1200, imageName: 'pinball.exe', windowTitle: '3D Pinball', workingSetBytes: 18 * 1024 * 1024, cpuMs: cpuMs * 2, threadCount: 4 },
					],
				};
			},
			{
				vmName: 'Windows XP',
				engineLabel: 'vibeBox Rust',
				defaultExpanded: false,
				defaultTab: 'graphs',
				sampleMs: 60_000,
				onTogglePause: () => {
					pauseClicks++;
				},
			}
		);

		assert.equal(overlay.isEnabled(), false);
		assert.equal(overlay.element.hidden, true);
		assert.equal(overlay.getHistory().length, 0);

		// Enabling starts sampling immediately
		overlay.setEnabled(true);
		assert.equal(overlay.isEnabled(), true);
		assert.equal(overlay.getHistory().length, 1);

		// No glowing status dots, no engine badge, and no redundant close button (toggleable via F12/View/status bar)
		assert.equal(overlay.element.querySelector('.vb-perf-status-dot'), null);
		assert.equal(overlay.element.querySelector('.vb-perf-engine-badge'), null);
		assert.equal(overlay.element.querySelector('.vb-perf-close-btn'), null);

		// Toggle button renders bracketless SVG '+' when collapsed and single '-' when expanded
		const expandBtn = overlay.element.querySelector('.vb-perf-expand-btn');
		assert.ok(expandBtn);
		assert.equal(expandBtn.textContent, '');
		assert.equal(expandBtn.querySelector('.vb-perf-toggle-icon')?.children.length, 2);

		// Expand via toggle button and take additional samples
		expandBtn.click();
		assert.equal(overlay.isExpanded(), true);
		assert.equal(expandBtn.textContent, '');
		assert.equal(expandBtn.querySelector('.vb-perf-toggle-icon')?.children.length, 1);
		overlay.sampleNow();
		overlay.sampleNow();
		assert.equal(overlay.getHistory().length, 3);

		// Graphs tab should populate SVG path data
		overlay.setTab('graphs');
		const linePaths = overlay.element.querySelectorAll('.vb-perf-graph-line');
		assert.equal(linePaths.length, 4);
		for (const p of linePaths) {
			assert.ok((p.getAttribute('d') ?? '').startsWith('M'), 'expected SVG graph path to be rendered');
		}

		// Consumers tab should render proportional segments and EXE/thread block cards
		overlay.setTab('consumers');
		const segs = overlay.element.querySelector('.vb-perf-pane-consumers').querySelectorAll('.vb-perf-block-seg');
		assert.ok(segs.length >= 2, 'expected proportional consumer block segments');
		const cards = overlay.element.querySelectorAll('.vb-perf-consumer-card').filter((c) => !c.hidden);
		assert.ok(cards.length >= 2, 'expected visible consumer cards');
		assert.ok(cards.some((c) => c.querySelector('.vb-perf-consumer-name')?.textContent === 'pinball.exe'));
		const threadBlocks = cards[0].querySelectorAll('.vb-perf-thr-blk');
		assert.ok(threadBlocks.length >= 1, 'expected thread consumer blocks on EXE card');

		// Runtime tab switches cleanly
		overlay.setTab('runtime');
		assert.equal(overlay.getTab(), 'runtime');
		assert.equal(overlay.element.querySelector('.vb-perf-pane-runtime').hidden, false);
		assert.equal(overlay.element.querySelector('.vb-perf-pane-graphs').hidden, true);

		// Pause control invokes callback
		const buttons = overlay.element.querySelectorAll('.vb-perf-btn');
		const pauseBtn = buttons.find((b) => b.textContent === 'Pause');
		assert.ok(pauseBtn);
		pauseBtn.click();
		assert.equal(pauseClicks, 1);

		// Toggle button collapses back cleanly
		expandBtn.click();
		assert.equal(overlay.isExpanded(), false);
		assert.equal(expandBtn.querySelector('.vb-perf-toggle-icon')?.children.length, 2);

		overlay.destroy();
		assert.equal(host.children.length, 0);
		overlay.setEnabled(true);
		assert.equal(overlay.isEnabled(), false);
	} finally {
		restore();
	}
});

test('defaultExpanded: false overrides stored expanded flag and wince100 stays collapsed and 480x240 centered', () => {
	const restore = installFakeDom();
	try {
		globalThis.localStorage.setItem('vibebox.view.perfOverlay', '1');
		globalThis.localStorage.setItem('vibebox.view.perfOverlay.expanded', '1');
		const host = new FakeElement('div');
		const overlay = createPerfOverlay(host, () => null, {
			vmName: 'Windows CE 1.0',
			defaultExpanded: false,
			sampleMs: 60_000,
		});
		assert.equal(overlay.isExpanded(), false);
		overlay.setEnabled(true);
		assert.equal(overlay.element.querySelector('.vb-perf-panel')?.hidden, true);
		overlay.destroy();
	} finally {
		restore();
	}

	const runtimeSrc = readFileSync(new URL('./runtime.ts', import.meta.url), 'utf8');
	assert.match(runtimeSrc, /session instanceof WinCe100Session \? \{ defaultExpanded: false \} : \{\}/);
	assert.match(runtimeSrc, /perfOverlay\.setEnabled\(session instanceof WinCe100Session \? false : isPerfOverlayEnabled\(\)\)/);
	assert.match(runtimeSrc, /if \(session instanceof WinCe100Session\)\s*\{\s*setDisplayScaleStyles\('hidden', '100%', '100%', undefined, undefined\);/);

	const cssSrc = readFileSync(new URL('./vibebox.css', import.meta.url), 'utf8');
	assert.match(cssSrc, /\.vibebox-screen:has\(\.wince100-viewport-outer\)/);

	const runnerSrc = readFileSync(new URL('../win32Runner.ts', import.meta.url), 'utf8');
	const mountStart = runnerSrc.indexOf('export function mountWinCe100InViewport(');
	assert.ok(mountStart >= 0, 'mountWinCe100InViewport should exist');
	const ce100Block = runnerSrc.slice(mountStart);
	const sizeMatches = ce100Block.match(/screenWidth:\s*480,\s*screenHeight:\s*240/g) ?? [];
	assert.equal(sizeMatches.length, 3, 'filesys, shell32, and child kernels must pass 480x240');
});
