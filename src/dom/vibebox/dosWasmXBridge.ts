// DosWasmX (DOSBox-X WASM) bridge for vibeBox (https://github.com/nbarkhina/DosWasmX, MIT / GPL-2.0).
// Runs DOSBox-X in an isolated iframe runner so DOS, Windows 3.1, Windows 95 and Windows 98 never block the desktop.
import { assetUrl } from '../types';
import { stompFetch } from '../browser';
import { vibeBoxStore } from './model';
import type { VmConfig, VmStorageSlot } from './model';
import { activeVmSessions } from './session';
import type { VmProcessMeta, VmSession, VmSessionCallbacks, VmSessionStats } from './session';
import {
	registerHostProcess,
	unregisterHostProcess,
	type HostProcessTelemetry,
} from '../hostProcessRegistry';

const SANDBOX_ORIGIN = 'https://vibeos.yeetahyeetah.workers.dev';
const SANDBOX_RUNNER_URL = `${SANDBOX_ORIGIN}/doswasmx-runner`;
const RUNNER_READY_TIMEOUT_MS = 6000;

interface RunnerDiskPayload {
	label: string;
	url?: string;
	buffer?: ArrayBuffer;
	useRelay?: boolean;
}

interface RunnerTarget {
	url: string;
	origin: string;
	crossOrigin: boolean;
}

function selectRunnerTarget(): RunnerTarget {
	if (location.hostname === 'vibeos.fracit.al') {
		return {
			url: SANDBOX_RUNNER_URL,
			origin: SANDBOX_ORIGIN,
			crossOrigin: true,
		};
	}
	return {
		url: assetUrl('/doswasmx-runner.html'),
		origin: location.origin,
		crossOrigin: false,
	};
}

const WIN95_DOSBOX_ZIP_URL = 'https://archive.org/download/win95_in_dosbox/package.zip';

function resolveDiskSlot(slot: VmStorageSlot | undefined, osFamily?: VmConfig['osFamily']): RunnerDiskPayload | null {
	if (!slot || slot.source === 'none') return null;

	if (slot.source === 'upload' && slot.uploadId) {
		const entry = vibeBoxStore.uploadedFiles.get(slot.uploadId);
		if (!entry) {
			throw new Error(`Uploaded disk image "${slot.label}" is no longer in memory`);
		}
		return {
			label: slot.label || entry.name,
			buffer: entry.buffer.slice(0),
		};
	}

	if (slot.source === 'remote' && slot.url) {
		if (slot.useParts) {
			if (osFamily === 'win95') {
				return {
					label: 'win95-package.zip',
					url: WIN95_DOSBOX_ZIP_URL,
					useRelay: true,
				};
			}
			if (osFamily === 'dos') {
				// DOSBox-X boots its built-in MS-DOS 6.22 environment without a chunked HDD.
				return null;
			}
			throw new Error(
				`DosWasmX requires a single disk image (.img, .vhd, .zip, or .iso). "${slot.label}" is a chunked v86 disk directory.`
			);
		}
		return {
			label: slot.label || slot.url,
			url: slot.url,
			useRelay: true,
		};
	}

	if (slot.source === 'preset') {
		const imageName = slot.image || slot.label;
		if (!imageName) return null;
		return {
			label: imageName,
			url: assetUrl(`/scripts/v86/images/${imageName}`),
			useRelay: false,
		};
	}

	return null;
}

export class DosWasmXSession implements VmSession {
	readonly vmId: string;
	readonly config: VmConfig;
	readonly engine = 'doswasmx' as const;

	private screenContainer: HTMLElement | null = null;
	private callbacks: VmSessionCallbacks = {};
	private iframe: HTMLIFrameElement | null = null;
	private targetOrigin = location.origin;
	private crossOrigin = false;
	private messageHandler: ((event: MessageEvent) => void) | null = null;

	private generation = 0;
	private destroyed = false;
	private running = false;
	private paused = false;
	private audioMuted = false;
	private cableConnected = false;
	private startedAt: number | null = null;
	private diskReads = 0;
	private diskWrites = 0;
	private nativeWidth = 640;
	private nativeHeight = 480;
	private reqIdCounter = 1;

	private pendingSaveState = new Map<number, { resolve: (buf: ArrayBuffer) => void; reject: (err: Error) => void }>();
	private pendingRestoreState = new Map<number, { resolve: () => void; reject: (err: Error) => void }>();
	private pendingRelayAborts = new Map<number, AbortController>();
	private lastPreviewDataUrl: string | null = null;
	private lastScreenshotDataUrl: string | null = null;
	private hostPid: number | null = null;
	private cpuUserMicros = 0;
	private cpuSystemMicros = 0;
	private lastCpuSampleMs = 0;
	private lastActivityMs = 0;
	private readonly processMeta?: VmProcessMeta;

	constructor(config: VmConfig, processMeta?: VmProcessMeta) {
		this.vmId = config.id;
		this.config = config;
		this.processMeta = processMeta;
		this.audioMuted = !config.audioEnabled;
	}

	getHostPid(): number | null {
		return this.hostPid;
	}

	getInstance(): HTMLIFrameElement | null {
		return this.iframe;
	}

	isRunning(): boolean {
		return this.running;
	}

	isPaused(): boolean {
		return this.paused;
	}

	isAudioMuted(): boolean {
		return this.audioMuted;
	}

	isCableConnected(): boolean {
		return this.cableConnected;
	}

	isRemote(): boolean {
		return this.crossOrigin;
	}

	async start(
		screenContainer: HTMLElement,
		callbacks: VmSessionCallbacks = {},
		_options?: { cold?: boolean }
	): Promise<void> {
		this.callbacks = callbacks;
		this.screenContainer = screenContainer;
		this.destroyed = false;
		this.paused = false;
		const sequence = ++this.generation;

		if (this.iframe) {
			this.teardownIframe();
		}

		activeVmSessions.set(this.vmId, this);
		vibeBoxStore.setState(this.vmId, 'running');
		this.registerProcess();
		this.callbacks.onProgress?.(`Loading ${this.config.name} (DOSBox-X)...`, 0);

		try {
			const hda = resolveDiskSlot(this.config.storage.hda, this.config.osFamily);
			const fda = resolveDiskSlot(this.config.storage.fda, this.config.osFamily);
			const cdrom = resolveDiskSlot(this.config.storage.cdrom, this.config.osFamily);

			let target = selectRunnerTarget();
			let mounted = await this.mountRunner(screenContainer, target, sequence);
			if (!mounted && target.crossOrigin && sequence === this.generation && !this.destroyed) {
				// Fall back to same-origin runner if cross-site worker route is unavailable.
				target = {
					url: assetUrl('/doswasmx-runner.html'),
					origin: location.origin,
					crossOrigin: false,
				};
				mounted = await this.mountRunner(screenContainer, target, sequence);
			}

			if (this.destroyed || sequence !== this.generation) {
				if (mounted) this.unmountIframe(mounted, screenContainer);
				return;
			}
			if (!mounted) {
				throw new Error('DosWasmX runner iframe failed to initialize');
			}

			this.iframe = mounted;
			this.targetOrigin = target.origin;
			this.crossOrigin = target.crossOrigin;
			this.startedAt = Date.now();
			this.diskReads = 0;
			this.diskWrites = 0;
			this.lastPreviewDataUrl = null;
			this.lastScreenshotDataUrl = null;

			this.attachMessageListener(mounted, target.origin, sequence);

			const transfer: Transferable[] = [];
			if (hda?.buffer instanceof ArrayBuffer) transfer.push(hda.buffer);
			if (fda?.buffer instanceof ArrayBuffer) transfer.push(fda.buffer);
			if (cdrom?.buffer instanceof ArrayBuffer) transfer.push(cdrom.buffer);

			this.postToRunner(
				{
					type: 'start',
					audioMuted: this.audioMuted,
					config: {
						name: this.config.name,
						osFamily: this.config.osFamily,
						memoryMb: this.config.memoryMb,
						vgaMemoryMb: this.config.vgaMemoryMb,
						bootOrder: this.config.bootOrder,
					},
					disks: {
						hda,
						fda,
						cdrom,
					},
				},
				transfer
			);
		} catch (error) {
			if (sequence === this.generation && !this.destroyed) {
				this.running = false;
				vibeBoxStore.setState(this.vmId, 'aborted');
				if (activeVmSessions.get(this.vmId) === this) {
					activeVmSessions.delete(this.vmId);
				}
				this.unregisterProcess();
				const msg = error instanceof Error ? error.message : String(error);
				this.callbacks.onError?.(msg);
			}
		}
	}

	private postToRunner(msg: Record<string, unknown>, transfer?: Transferable[]): void {
		const win = this.iframe?.contentWindow;
		if (!win) return;
		try {
			if (transfer && transfer.length > 0) {
				win.postMessage(msg, this.targetOrigin, transfer);
			} else {
				win.postMessage(msg, this.targetOrigin);
			}
		} catch {
			// Ignore postMessage failures during teardown.
		}
	}

	private unmountIframe(iframe: HTMLIFrameElement, container: HTMLElement | null): void {
		if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
		if (!container) return;
		for (const child of Array.from(container.children)) {
			if (child instanceof HTMLElement && child.dataset.doswasmxHidden === 'true') {
				child.style.display = child.dataset.doswasmxPrevDisplay ?? '';
				delete child.dataset.doswasmxHidden;
				delete child.dataset.doswasmxPrevDisplay;
			}
		}
	}

	private mountRunner(
		screenContainer: HTMLElement,
		target: RunnerTarget,
		sequence: number
	): Promise<HTMLIFrameElement | null> {
		return new Promise<HTMLIFrameElement | null>((resolve) => {
			for (const child of Array.from(screenContainer.children)) {
				if (child instanceof HTMLElement && !child.classList.contains('vibebox-runner-frame')) {
					if (child.dataset.doswasmxHidden !== 'true') {
						child.dataset.doswasmxPrevDisplay = child.style.display;
						child.dataset.doswasmxHidden = 'true';
						child.style.display = 'none';
					}
				}
			}

			const iframe = document.createElement('iframe');
			iframe.className = 'vibebox-runner-frame';
			iframe.src = target.url;
			iframe.setAttribute('allow', 'fullscreen');
			iframe.style.width = '100%';
			iframe.style.height = '100%';
			iframe.style.border = '0';
			iframe.style.display = 'block';
			iframe.style.background = '#000000';

			let settled = false;
			const finish = (ready: boolean): void => {
				if (settled) return;
				settled = true;
				window.clearTimeout(timer);
				window.removeEventListener('message', onReady);
				if (!ready || this.destroyed || sequence !== this.generation) {
					this.unmountIframe(iframe, screenContainer);
					resolve(null);
					return;
				}
				resolve(iframe);
			};

			const onReady = (event: MessageEvent): void => {
				if (event.origin !== target.origin || event.source !== iframe.contentWindow) return;
				const data = event.data as { type?: string } | null;
				if (data && data.type === 'runner-ready') {
					finish(true);
				}
			};

			const timer = window.setTimeout(() => {
				finish(false);
			}, RUNNER_READY_TIMEOUT_MS);

			iframe.addEventListener('error', () => finish(false), { once: true });
			window.addEventListener('message', onReady);
			screenContainer.style.width = '100%';
			screenContainer.style.height = '100%';
			screenContainer.style.transform = '';
			screenContainer.appendChild(iframe);
		});
	}

	private attachMessageListener(iframe: HTMLIFrameElement, expectedOrigin: string, sequence: number): void {
		if (this.messageHandler) {
			window.removeEventListener('message', this.messageHandler);
			this.messageHandler = null;
		}

		const onMessage = (event: MessageEvent): void => {
			if (event.origin !== expectedOrigin || event.source !== iframe.contentWindow) return;
			if (sequence !== this.generation || this.destroyed) return;
			const msg = event.data as Record<string, unknown> | null;
			if (!msg || typeof msg.type !== 'string') return;

			switch (msg.type) {
				case 'emulator-started':
					this.running = true;
					this.paused = false;
					vibeBoxStore.setState(this.vmId, 'running');
					this.callbacks.onReady?.();
					window.setTimeout(() => {
						if (sequence === this.generation && !this.destroyed && this.iframe) {
							this.capturePreview();
						}
					}, 1500);
					break;
				case 'emulator-ready':
					this.callbacks.onReady?.();
					break;
				case 'emulator-stopped':
					this.paused = true;
					this.running = false;
					vibeBoxStore.setState(this.vmId, 'paused');
					this.callbacks.onStopped?.();
					break;
				case 'download-progress': {
					const total = typeof msg.total === 'number' ? msg.total : 0;
					const loaded = typeof msg.loaded === 'number' ? msg.loaded : 0;
					const fileName = typeof msg.file_name === 'string' ? msg.file_name : 'disk';
					if (total > 0) {
						const fraction = Math.max(0, Math.min(1, loaded / total));
						this.callbacks.onProgress?.(fileName, fraction);
					}
					break;
				}
				case 'error':
					this.running = false;
					vibeBoxStore.setState(this.vmId, 'aborted');
					if (activeVmSessions.get(this.vmId) === this) {
						activeVmSessions.delete(this.vmId);
					}
					this.unregisterProcess();
					this.callbacks.onError?.(typeof msg.message === 'string' ? msg.message : 'DosWasmX runner error');
					break;
				case 'ide-read-end': {
					this.diskReads++;
					this.lastActivityMs = performance.now();
					const drive = msg.drive === 'fd' ? 'fd' : msg.drive === 'cd' ? 'cd' : 'hd';
					this.callbacks.onDiskActivity?.(drive, 'read');
					break;
				}
				case 'screen-set-size-graphical':
					if (typeof msg.width === 'number' && typeof msg.height === 'number' && msg.width > 0 && msg.height > 0) {
						this.nativeWidth = msg.width;
						this.nativeHeight = msg.height;
						this.callbacks.onScreenSize?.(msg.width, msg.height, true);
					}
					break;
				case 'capturePreview-result':
					if (typeof msg.dataUrl === 'string' && msg.dataUrl) {
						this.lastPreviewDataUrl = msg.dataUrl;
						vibeBoxStore.setPreview(this.vmId, msg.dataUrl);
					}
					break;
				case 'captureScreenshot-result':
					if (typeof msg.dataUrl === 'string' && msg.dataUrl) {
						this.lastScreenshotDataUrl = msg.dataUrl;
						vibeBoxStore.setPreview(this.vmId, msg.dataUrl);
					}
					break;
				case 'saveState-result': {
					const reqId = typeof msg.reqId === 'number' ? msg.reqId : -1;
					const pending = this.pendingSaveState.get(reqId);
					if (pending) {
						this.pendingSaveState.delete(reqId);
						if (msg.buffer instanceof ArrayBuffer) pending.resolve(msg.buffer);
						else pending.reject(new Error(typeof msg.error === 'string' ? msg.error : 'Failed to save state'));
					}
					break;
				}
				case 'restoreState-result': {
					const reqId = typeof msg.reqId === 'number' ? msg.reqId : -1;
					const pending = this.pendingRestoreState.get(reqId);
					if (pending) {
						this.pendingRestoreState.delete(reqId);
						if (typeof msg.error === 'string' && msg.error) pending.reject(new Error(msg.error));
						else pending.resolve();
					}
					break;
				}
				case 'relay-fetch':
					this.handleRemoteRelayFetch(
						msg as unknown as {
							reqId: number;
							method?: string;
							url?: string;
							headers?: Record<string, string>;
							body?: string | ArrayBuffer | null;
						}
					);
					break;
				case 'relay-fetch-abort':
					if (typeof msg.reqId === 'number') {
						const ac = this.pendingRelayAborts.get(msg.reqId);
						if (ac) {
							ac.abort();
							this.pendingRelayAborts.delete(msg.reqId);
						}
					}
					break;
			}
		};

		this.messageHandler = onMessage;
		window.addEventListener('message', onMessage);
	}

	private handleRemoteRelayFetch(msg: {
		reqId: number;
		method?: string;
		url?: string;
		headers?: Record<string, string>;
		body?: string | ArrayBuffer | null;
	}): void {
		const reqId = msg.reqId;
		if (typeof reqId !== 'number' || typeof msg.url !== 'string') return;
		const abort = new AbortController();
		this.pendingRelayAborts.set(reqId, abort);

		void (async () => {
			try {
				const response = await stompFetch(msg.url!, {
					method: msg.method || 'GET',
					headers: { 'Accept-Encoding': 'identity', ...(msg.headers ?? {}) },
					body: msg.body ?? undefined,
					signal: abort.signal,
				});
				if (!response.ok) {
					throw new Error(`HTTP ${response.status} ${response.statusText}`.trim());
				}
				const total = Number(response.headers.get('content-length')) || 0;
				const chunks: Uint8Array[] = [];
				let loaded = 0;
				let lastProgressAt = 0;
				if (response.body) {
					const reader = response.body.getReader();
					for (;;) {
						const part = await reader.read();
						if (part.done) break;
						chunks.push(part.value);
						loaded += part.value.byteLength;
						const now = performance.now();
						if (now - lastProgressAt >= 120 || (total > 0 && loaded >= total)) {
							lastProgressAt = now;
							this.postToRunner({ type: 'relay-fetch-progress', reqId, loaded, total });
						}
					}
				}
				if (abort.signal.aborted) return;
				const bytes = new Uint8Array(loaded);
				let offset = 0;
				for (const chunk of chunks) {
					bytes.set(chunk, offset);
					offset += chunk.byteLength;
				}
				this.pendingRelayAborts.delete(reqId);
				this.postToRunner(
					{
						type: 'relay-fetch-result',
						reqId,
						ok: true,
						status: response.status,
						statusText: response.statusText,
						headers: [...response.headers.entries()],
						body: bytes.buffer,
					},
					[bytes.buffer]
				);
			} catch (error) {
				this.pendingRelayAborts.delete(reqId);
				if (abort.signal.aborted) return;
				console.error('doswasmx disk relay:', msg.url, error);
				this.postToRunner({
					type: 'relay-fetch-result',
					reqId,
					ok: false,
					status: 0,
					statusText: '',
					headers: [],
					error: error instanceof Error ? error.message : String(error),
				});
			}
		})();
	}

	async stop(): Promise<void> {
		await this.pause();
	}

	async pause(): Promise<void> {
		if (!this.iframe || this.paused) return;
		this.paused = true;
		this.running = false;
		this.postToRunner({ type: 'pause' });
		vibeBoxStore.setState(this.vmId, 'paused');
	}

	resume(): void {
		if (!this.iframe) return;
		this.paused = false;
		this.running = true;
		this.postToRunner({ type: 'resume' });
		vibeBoxStore.setState(this.vmId, 'running');
	}

	reset(): void {
		if (!this.iframe) return;
		this.paused = false;
		this.running = true;
		this.postToRunner({ type: 'restart' });
		vibeBoxStore.setState(this.vmId, 'running');
	}

	restart(): void {
		this.reset();
	}

	acpiShutdown(): void {
		void this.pause();
	}

	focus(): void {
		if (this.iframe) {
			this.iframe.focus({ preventScroll: true });
			this.postToRunner({ type: 'focus' });
			return;
		}
		this.screenContainer?.focus({ preventScroll: true });
	}

	async sendCtrlAltDel(): Promise<void> {
		if (!this.iframe) return;
		this.postToRunner({ type: 'ctrlAltDel' });
	}

	async sendCtrlAltBackspace(): Promise<void> {
		if (!this.iframe) return;
		this.postToRunner({ type: 'sendKeys', scancodes: [0x1d, 0x38, 0x0e, 0x8e, 0xb8, 0x9d] });
	}

	async sendScancodes(codes: number[]): Promise<void> {
		if (!this.iframe || codes.length === 0) return;
		this.postToRunner({ type: 'sendKeys', scancodes: codes });
	}

	async sendText(text: string): Promise<void> {
		if (!this.iframe || !text) return;
		this.postToRunner({ type: 'sendKeys', text });
	}

	setKeyboardEnabled(enabled: boolean): void {
		if (!enabled && document.activeElement === this.iframe) {
			return;
		}
		this.postToRunner({ type: 'setKeyboard', enabled });
	}

	setMouseEnabled(enabled: boolean): void {
		this.postToRunner({ type: 'setMouse', enabled });
	}

	lockMouse(): void {
		this.postToRunner({ type: 'lockMouse' });
	}

	setAudioMuted(muted: boolean): void {
		this.audioMuted = muted;
		this.postToRunner({ type: 'setAudioMuted', muted });
	}

	setCableConnected(connected: boolean): void {
		this.cableConnected = connected;
	}

	setFocused(_focused: boolean): void {
		// Focus is tracked inside the isolated runner iframe.
	}

	setVisible(_visible: boolean): void {
		// Visibility is managed by the parent window container.
	}

	setScale(mode: 'fit' | 'fill' | 'fixed', scale?: number): void {
		this.postToRunner({ type: 'setScale', mode, scale });
	}

	getNativeDisplaySize(): { width: number; height: number; isGraphical: boolean } {
		return {
			width: this.nativeWidth,
			height: this.nativeHeight,
			isGraphical: true,
		};
	}

	capturePreview(): string | null {
		if (this.iframe) {
			const reqId = this.reqIdCounter++;
			this.postToRunner({ type: 'capturePreview', reqId });
		}
		return this.lastPreviewDataUrl;
	}

	captureScreenshot(): string | null {
		if (this.iframe) {
			const reqId = this.reqIdCounter++;
			this.postToRunner({ type: 'captureScreenshot', reqId });
		}
		return this.lastScreenshotDataUrl ?? this.lastPreviewDataUrl;
	}

	saveState(): Promise<ArrayBuffer> {
		if (!this.iframe) return Promise.reject(new Error('VM is not running'));
		const reqId = this.reqIdCounter++;
		return new Promise<ArrayBuffer>((resolve, reject) => {
			this.pendingSaveState.set(reqId, { resolve, reject });
			this.postToRunner({ type: 'saveState', reqId });
		});
	}

	restoreState(buf: ArrayBuffer): Promise<void> {
		if (!this.iframe) return Promise.reject(new Error('VM is not running'));
		const reqId = this.reqIdCounter++;
		const copy = buf.slice(0);
		return new Promise<void>((resolve, reject) => {
			this.pendingRestoreState.set(reqId, { resolve, reject });
			this.postToRunner({ type: 'restoreState', reqId, buffer: copy }, [copy]);
		});
	}

	getStats(): VmSessionStats {
		return {
			running: this.running,
			paused: this.paused,
			startedAt: this.startedAt,
			uptimeMs: this.startedAt ? Date.now() - this.startedAt : 0,
			memoryMb: this.config.memoryMb,
			cpuCount: 1,
			engine: this.engine,
			net: { txPackets: 0, rxPackets: 0, txBytes: 0, rxBytes: 0 },
			diskReads: this.diskReads,
			diskWrites: this.diskWrites,
		};
	}

	private teardownIframe(): void {
		for (const ac of this.pendingRelayAborts.values()) ac.abort();
		this.pendingRelayAborts.clear();
		for (const pending of this.pendingSaveState.values()) {
			pending.reject(new Error('VM session closed'));
		}
		this.pendingSaveState.clear();
		for (const pending of this.pendingRestoreState.values()) {
			pending.reject(new Error('VM session closed'));
		}
		this.pendingRestoreState.clear();
		this.postToRunner({ type: 'stop' });
		if (this.messageHandler) {
			window.removeEventListener('message', this.messageHandler);
			this.messageHandler = null;
		}
		if (this.iframe) {
			this.unmountIframe(this.iframe, this.screenContainer);
			this.iframe = null;
		}
		this.running = false;
	}

	private registerProcess(): void {
		this.unregisterProcess();
		const now = performance.now();
		this.cpuUserMicros = 0;
		this.cpuSystemMicros = 0;
		this.lastCpuSampleMs = now;
		this.lastActivityMs = now;
		this.hostPid = registerHostProcess({
			comm: 'doswasmx',
			cmdline: this.processMeta?.cmdline?.length
				? [...this.processMeta.cmdline]
				: ['doswasmx', '--vm', this.config.name, '--ram', `${this.config.memoryMb}M`],
			execPath: this.processMeta?.execPath ?? '/bin/doswasmx',
			cwd: this.processMeta?.cwd,
			runtime: 'wasm',
			startTime: this.startedAt ?? Date.now(),
			getTelemetry: () => this.sampleProcessTelemetry(),
			onSignal: (signal) => this.handleHostSignal(signal),
		});
	}

	private unregisterProcess(): void {
		if (this.hostPid !== null) {
			unregisterHostProcess(this.hostPid);
			this.hostPid = null;
		}
	}

	private sampleProcessTelemetry(): HostProcessTelemetry {
		const ramBytes = this.config.memoryMb * 1024 * 1024;
		const wasmHeapBytes = 24 * 1024 * 1024;
		const fullBytes = ramBytes + wasmHeapBytes;
		const rssBytes = this.paused ? Math.round(ramBytes * 0.85 + wasmHeapBytes * 0.5) : fullBytes;

		const now = performance.now();
		const dtMs = this.lastCpuSampleMs > 0 ? Math.max(0, now - this.lastCpuSampleMs) : 0;
		this.lastCpuSampleMs = now;
		const active = !this.destroyed && this.running && !this.paused;

		if (active && dtMs > 0) {
			const recentIo = now - this.lastActivityMs < 2000;
			const busyFraction = recentIo ? 0.55 : 0.3;
			const totalUs = Math.round(dtMs * busyFraction * 1000);
			const sysUs = Math.round(totalUs * 0.15);
			this.cpuUserMicros += totalUs - sysUs;
			this.cpuSystemMicros += sysUs;
		}

		return {
			state: active ? 'R' : this.paused ? 'T' : 'S',
			rssBytes,
			vsizeBytes: fullBytes,
			userMicros: this.cpuUserMicros,
			systemMicros: this.cpuSystemMicros,
			threadCount: 1,
		};
	}

	private handleHostSignal(signal: string): boolean {
		if (signal === 'SIGTERM' || signal === 'SIGKILL' || signal === 'SIGINT' || signal === 'SIGHUP') {
			this.callbacks.onKilled?.();
			void this.destroy();
			return true;
		}
		if (signal === 'SIGSTOP' || signal === 'SIGTSTP') {
			void this.pause();
			return true;
		}
		if (signal === 'SIGCONT') {
			this.resume();
			return true;
		}
		return true;
	}

	async destroy(): Promise<void> {
		if (this.destroyed) return;
		this.destroyed = true;
		this.generation++;
		this.unregisterProcess();
		this.teardownIframe();
		if (activeVmSessions.get(this.vmId) === this) {
			activeVmSessions.delete(this.vmId);
		}
		vibeBoxStore.setState(this.vmId, 'powered-off');
		this.callbacks.onStopped?.();
	}
}
