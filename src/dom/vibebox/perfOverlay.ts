// FPS / MIPS overlay for vibeBox VM displays (View menu in the vibeBox runtime window and the
// QEMU window). It reads counters the runner already reports (telemetry every 250 ms and the
// GPU worker's presents per second), so it adds no per-frame work: one 500 ms timer while shown.

const PERF_OVERLAY_KEY = 'vibebox.view.perfOverlay';
const SAMPLE_MS = 500;

export interface PerfCounters {
	// frames the host presented per second (GPU worker or 2D fallback), when known
	hostFps: number | null;
	// cumulative framebuffer updates the guest published
	guestFrames: number;
	// cumulative guest instructions
	instructions: number;
	// guest NIC and Wisp relay counters, null until the guest has a network stack
	net?: {
		framesFromGuest: number;
		framesToGuest: number;
		bytesFromGuest: number;
		bytesToGuest: number;
		tcpActive: number;
		relayLatencyMs: number;
	} | null;
}

export function isPerfOverlayEnabled(): boolean {
	try {
		return localStorage.getItem(PERF_OVERLAY_KEY) === '1';
	} catch {
		return false;
	}
}

export function setPerfOverlayEnabled(enabled: boolean): void {
	try {
		if (enabled) localStorage.setItem(PERF_OVERLAY_KEY, '1');
		else localStorage.removeItem(PERF_OVERLAY_KEY);
	} catch {
		// private mode or quota: the toggle still applies to this window
	}
}

function formatRate(bytesPerSec: number): string {
	if (bytesPerSec >= 1024 * 1024) return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
	return `${(bytesPerSec / 1024).toFixed(0)} KB/s`;
}

function formatIps(ips: number): string {
	if (ips >= 1_000_000) return `${(ips / 1_000_000).toFixed(1)} MIPS`;
	if (ips >= 1_000) return `${(ips / 1_000).toFixed(0)} KIPS`;
	return `${Math.round(ips)} IPS`;
}

export interface PerfOverlay {
	readonly element: HTMLElement;
	setEnabled(enabled: boolean): void;
	isEnabled(): boolean;
	destroy(): void;
}

export function createPerfOverlay(host: HTMLElement, read: () => PerfCounters | null): PerfOverlay {
	const el = document.createElement('div');
	el.className = 'vb-perf-overlay';
	el.setAttribute('aria-live', 'off');
	el.hidden = true;
	host.appendChild(el);

	let timer = 0;
	let last: { at: number; guestFrames: number; instructions: number; packets: number; bytes: number } | null = null;

	const sample = (): void => {
		const counters = read();
		const now = performance.now();
		if (!counters) {
			el.textContent = 'Host -- fps | Guest -- fps | -- MIPS';
			last = null;
			return;
		}
		const prev = last;
		const net = counters.net ?? null;
		const packets = net ? net.framesFromGuest + net.framesToGuest : 0;
		const bytes = net ? net.bytesFromGuest + net.bytesToGuest : 0;
		last = { at: now, guestFrames: counters.guestFrames, instructions: counters.instructions, packets, bytes };
		if (!prev || now <= prev.at) return;
		const dt = (now - prev.at) / 1000;
		// a reset or restore starts the counters over: show zero rather than a negative rate
		const guestFps = Math.max(0, (counters.guestFrames - prev.guestFrames) / dt);
		const ips = Math.max(0, (counters.instructions - prev.instructions) / dt);
		const hostFps = counters.hostFps === null ? '--' : String(Math.round(counters.hostFps));
		let text = `Host ${hostFps} fps | Guest ${Math.round(guestFps)} fps | ${formatIps(ips)}`;
		if (net) {
			const pps = Math.max(0, (packets - prev.packets) / dt);
			const bps = Math.max(0, (bytes - prev.bytes) / dt);
			const rtt = net.relayLatencyMs > 0 ? ` | relay ${Math.round(net.relayLatencyMs)} ms` : '';
			text += ` | Net ${Math.round(pps)} pkt/s ${formatRate(bps)} ${net.tcpActive} conn${rtt}`;
		}
		el.textContent = text;
	};

	const setEnabled = (enabled: boolean): void => {
		el.hidden = !enabled;
		if (timer) {
			window.clearInterval(timer);
			timer = 0;
		}
		last = null;
		if (!enabled) return;
		el.textContent = 'Host -- fps | Guest -- fps | -- MIPS';
		sample();
		timer = window.setInterval(sample, SAMPLE_MS);
	};

	return {
		element: el,
		setEnabled,
		isEnabled: () => !el.hidden,
		destroy: () => {
			if (timer) window.clearInterval(timer);
			timer = 0;
			el.remove();
		},
	};
}
