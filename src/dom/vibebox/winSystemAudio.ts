// Authentic Windows system sound player backed by extracted Microsoft PCM .wav
// files under /sounds/windows-real/ for all 11 Windows editions, plus an Intel
// 8254 PIT IBM PC Speaker path reserved strictly for hardware beeps
// (MessageBeep(0xFFFFFFFF) / console BEL). Windows OS events never synthesize
// tones or melodies; unmapped events or unavailable audio environments no-op.

export type WinAudioEditionId =
	| 'win31'
	| 'win95'
	| 'win98'
	| 'winme'
	| 'winnt4'
	| 'win2k'
	| 'winxp'
	| 'win7'
	| 'win81'
	| 'win10'
	| 'win11';

export type WinSoundEvent =
	| 'startup'
	| 'shutdown'
	| 'logon'
	| 'logoff'
	| 'default'
	| 'ding'
	| 'exclamation'
	| 'critical'
	| 'error'
	| 'asterisk'
	| 'notify'
	| 'balloon'
	| 'menuPopup'
	| 'navClick'
	| 'recycle'
	| 'hardwareInsert'
	| 'hardwareRemove'
	| 'deviceConnect'
	| 'deviceDisconnect'
	| 'uac'
	| 'maximize'
	| 'minimize'
	| 'pcSpeakerBeep';

export interface WinSystemAudioOptions {
	volume?: number;
	muted?: boolean;
}

interface AudioContextHost {
	AudioContext?: typeof AudioContext;
	webkitAudioContext?: typeof AudioContext;
}

type EraWavMap = Readonly<Partial<Record<WinSoundEvent, string>>>;

export const WIN_AUDIO_EDITIONS: readonly WinAudioEditionId[] = [
	'win31',
	'win95',
	'win98',
	'winme',
	'winnt4',
	'win2k',
	'winxp',
	'win7',
	'win81',
	'win10',
	'win11',
];

const SOUND_BASE = '/sounds/windows-real';

const u = (rel: string): string => `${SOUND_BASE}/${rel}`;

const WIN98_COMMON: EraWavMap = {
	default: u('win98/ding.wav'),
	ding: u('win98/ding.wav'),
	exclamation: u('win98/chord.wav'),
	critical: u('win98/chord.wav'),
	error: u('win98/chord.wav'),
	asterisk: u('win98/chord.wav'),
	notify: u('win98/notify.wav'),
	balloon: u('win98/notify.wav'),
	menuPopup: u('win98/nav-click.wav'),
	navClick: u('win98/nav-click.wav'),
	recycle: u('win98/recycle.wav'),
};

const WIN2K_SCHEME: EraWavMap = {
	...WIN98_COMMON,
	startup: u('win2k/logon.wav'),
	logon: u('win2k/logon.wav'),
	shutdown: u('win2k/logoff.wav'),
	logoff: u('win2k/logoff.wav'),
	hardwareInsert: u('win2k/hardware-insert.wav'),
	hardwareRemove: u('win2k/hardware-remove.wav'),
	deviceConnect: u('win2k/hardware-insert.wav'),
	deviceDisconnect: u('win2k/hardware-remove.wav'),
};

// Default sound scheme for Windows 8.1, 10, and 11.
// Real Windows 8/8.1/10/11 leave logon, logoff, shutdown, menuPopup, minimize,
// and maximize unassigned (silent) in the default scheme. Windows 8.1 and 10
// also leave startup disabled by default; only Windows 11 enables its own
// startup chime by default.
const WIN_MODERN_COMMON: EraWavMap = {
	default: u('win11/background.wav'),
	ding: u('win11/background.wav'),
	exclamation: u('win11/background.wav'),
	critical: u('win11/foreground.wav'),
	error: u('win11/foreground.wav'),
	asterisk: u('win11/background.wav'),
	notify: u('win11/notify.wav'),
	balloon: u('win11/notify.wav'),
	navClick: u('win7/nav-click.wav'),
	recycle: u('win7/recycle.wav'),
	hardwareInsert: u('win11/hardware-insert.wav'),
	hardwareRemove: u('win11/hardware-remove.wav'),
	deviceConnect: u('win11/hardware-insert.wav'),
	deviceDisconnect: u('win11/hardware-remove.wav'),
	uac: u('win11/foreground.wav'),
};

const ERA_WAV_FILES: Readonly<Record<WinAudioEditionId, EraWavMap>> = {
	win31: {
		startup: u('win31/tada.wav'),
		logon: u('win31/tada.wav'),
		shutdown: u('win31/chimes.wav'),
		logoff: u('win31/chimes.wav'),
		default: u('win31/ding.wav'),
		ding: u('win31/ding.wav'),
		exclamation: u('win31/chord.wav'),
		critical: u('win31/chord.wav'),
		error: u('win31/chord.wav'),
		asterisk: u('win31/chord.wav'),
		notify: u('win31/tada.wav'),
		balloon: u('win31/ding.wav'),
	},
	win95: {
		startup: u('win95/startup.wav'),
		logon: u('win95/startup.wav'),
		shutdown: u('win31/chimes.wav'),
		logoff: u('win31/chimes.wav'),
		default: u('win31/ding.wav'),
		ding: u('win31/ding.wav'),
		exclamation: u('win31/chord.wav'),
		critical: u('win31/chord.wav'),
		error: u('win31/chord.wav'),
		asterisk: u('win31/chord.wav'),
		notify: u('win31/tada.wav'),
		balloon: u('win31/ding.wav'),
		recycle: u('win98/recycle.wav'),
	},
	win98: {
		...WIN98_COMMON,
		startup: u('win98/startup.wav'),
		logon: u('win98/startup.wav'),
		shutdown: u('win98/logoff.wav'),
		logoff: u('win98/logoff.wav'),
	},
	winme: {
		...WIN98_COMMON,
		startup: u('winme/startup.wav'),
		logon: u('winme/startup.wav'),
		shutdown: u('winme/logoff.wav'),
		logoff: u('winme/logoff.wav'),
	},
	winnt4: {
		startup: u('winnt4/logon.wav'),
		logon: u('winnt4/logon.wav'),
		shutdown: u('winnt4/logoff.wav'),
		logoff: u('winnt4/logoff.wav'),
		default: u('win31/ding.wav'),
		ding: u('win31/ding.wav'),
		exclamation: u('win31/chord.wav'),
		critical: u('win31/chord.wav'),
		error: u('win31/chord.wav'),
		asterisk: u('win31/chord.wav'),
		notify: u('win31/tada.wav'),
		balloon: u('win31/ding.wav'),
	},
	win2k: WIN2K_SCHEME,
	winxp: {
		startup: u('winxp/startup.wav'),
		logon: u('winxp/logon.wav'),
		logoff: u('winxp/logoff.wav'),
		shutdown: u('winxp/shutdown.wav'),
		default: u('winxp/default.wav'),
		ding: u('winxp/ding.wav'),
		exclamation: u('winxp/exclamation.wav'),
		critical: u('winxp/critical.wav'),
		error: u('winxp/error.wav'),
		asterisk: u('winxp/error.wav'),
		notify: u('winxp/notify.wav'),
		balloon: u('winxp/balloon.wav'),
		menuPopup: u('winxp/menu.wav'),
		navClick: u('winxp/nav-click.wav'),
		recycle: u('winxp/recycle.wav'),
		hardwareInsert: u('winxp/hardware-insert.wav'),
		hardwareRemove: u('winxp/hardware-remove.wav'),
		deviceConnect: u('winxp/hardware-insert.wav'),
		deviceDisconnect: u('winxp/hardware-remove.wav'),
		minimize: u('winxp/minimize.wav'),
		maximize: u('winxp/restore.wav'),
	},
	win7: {
		startup: u('win7/startup.wav'),
		logon: u('win7/logon.wav'),
		logoff: u('win7/logoff.wav'),
		shutdown: u('win7/shutdown.wav'),
		default: u('win7/default.wav'),
		ding: u('win7/ding.wav'),
		exclamation: u('win7/exclamation.wav'),
		critical: u('win7/critical.wav'),
		error: u('win7/error.wav'),
		asterisk: u('win7/error.wav'),
		notify: u('win7/notify.wav'),
		balloon: u('win7/balloon.wav'),
		menuPopup: u('win7/menu.wav'),
		navClick: u('win7/nav-click.wav'),
		recycle: u('win7/recycle.wav'),
		hardwareInsert: u('win7/hardware-insert.wav'),
		hardwareRemove: u('win7/hardware-remove.wav'),
		deviceConnect: u('win7/hardware-insert.wav'),
		deviceDisconnect: u('win7/hardware-remove.wav'),
		uac: u('win7/uac.wav'),
		minimize: u('win7/minimize.wav'),
		maximize: u('win7/restore.wav'),
	},
	win81: {
		...WIN_MODERN_COMMON,
	},
	win10: {
		...WIN_MODERN_COMMON,
	},
	win11: {
		...WIN_MODERN_COMMON,
		startup: u('win11/startup.wav'),
	},
};

// Map loose edition strings (for example "xp", "tiny10", "windows-11", "nt4", "8.1")
// onto the 11 canonical Windows editions.
export function normalizeWinAudioEdition(editionId: string | null | undefined): WinAudioEditionId {
	if (editionId == null || editionId === '') return 'win10';
	const raw = editionId.trim().toLowerCase();
	if (
		raw === 'win31' ||
		raw === 'win95' ||
		raw === 'win98' ||
		raw === 'winme' ||
		raw === 'winnt4' ||
		raw === 'win2k' ||
		raw === 'winxp' ||
		raw === 'win7' ||
		raw === 'win81' ||
		raw === 'win10' ||
		raw === 'win11'
	) {
		return raw;
	}
	// Check 16-bit Windows versions before "11"/"10" so "win311" and "win101"
	// do not match Windows 11 or Windows 10.
	if (
		raw === '31' ||
		raw === '311' ||
		raw.includes('win101') ||
		raw.includes('windows 1.') ||
		raw.includes('windows-1.') ||
		raw.includes('win203') ||
		raw.includes('windows 2.') ||
		raw.includes('windows-2.') ||
		raw.includes('win30') ||
		raw.includes('win31') ||
		raw.includes('windows 3') ||
		raw.includes('windows-3') ||
		raw.includes('3.1')
	) {
		return 'win31';
	}
	if (raw.includes('11')) return 'win11';
	if (raw.includes('10')) return 'win10';
	if (
		raw.includes('81') ||
		raw.includes('8.1') ||
		raw.includes('win8') ||
		raw.includes('windows 8') ||
		raw.includes('windows-8')
	) {
		return 'win81';
	}
	if (raw.includes('7') || raw.includes('vista')) return 'win7';
	if (raw.includes('xp')) return 'winxp';
	if (raw.includes('2k') || raw.includes('2000')) return 'win2k';
	if (raw.includes('nt')) return 'winnt4';
	if (
		raw === 'me' ||
		raw.includes('winme') ||
		raw.includes('windows me') ||
		raw.includes('windows-me') ||
		raw.includes('millennium')
	) {
		return 'winme';
	}
	if (raw.includes('98')) return 'win98';
	if (raw.includes('95')) return 'win95';
	return 'win10';
}

export function getWinSoundUrl(
	editionId: WinAudioEditionId | string,
	event: WinSoundEvent,
): string | null {
	if (event === 'pcSpeakerBeep') return null;
	const era = normalizeWinAudioEdition(editionId);
	return ERA_WAV_FILES[era]?.[event] ?? null;
}

function clampUnitVolume(volume: number): number {
	if (!Number.isFinite(volume)) return 0.75;
	if (volume <= 0) return 0;
	if (volume >= 1) return 1;
	return volume;
}

function clampPitFrequency(freqHz: number): number {
	if (!Number.isFinite(freqHz)) return 750;
	// Intel 8254 PIT clock is 1,193,182 Hz with a 16-bit divisor (~18.2 Hz min).
	if (freqHz < 37) return 37;
	if (freqHz > 18000) return 18000;
	return freqHz;
}

function clampBeepDurationMs(durationMs: number): number {
	if (!Number.isFinite(durationMs)) return 120;
	if (durationMs < 10) return 10;
	if (durationMs > 2000) return 2000;
	return durationMs;
}

function resolveAudioContextCtor(): (typeof AudioContext) | null {
	if (typeof globalThis === 'undefined') return null;
	const host = globalThis as unknown as AudioContextHost;
	const ctor = host.AudioContext ?? host.webkitAudioContext ?? null;
	return typeof ctor === 'function' ? ctor : null;
}

export class WinSystemAudio {
	private ctx: AudioContext | null = null;
	private masterGain: GainNode | null = null;
	private readonly decodedBuffers = new Map<string, AudioBuffer>();
	private readonly inflightLoads = new Map<string, Promise<AudioBuffer | null>>();
	private readonly failedUrls = new Set<string>();
	private readonly activeSources = new Set<AudioBufferSourceNode>();
	private readonly activeOscillators = new Set<OscillatorNode>();
	private readonly activeElements = new Set<HTMLAudioElement>();
	private volume: number;
	private muted: boolean;
	private unavailable = false;
	private disposed = false;

	constructor(options?: WinSystemAudioOptions) {
		this.volume = clampUnitVolume(options?.volume ?? 0.75);
		this.muted = Boolean(options?.muted ?? false);
	}

	getVolume(): number {
		return this.volume;
	}

	setVolume(volume: number): void {
		this.volume = clampUnitVolume(volume);
		this.syncMasterGain();
	}

	isMuted(): boolean {
		return this.muted;
	}

	setMuted(muted: boolean): void {
		this.muted = Boolean(muted);
		this.syncMasterGain();
	}

	resume(): boolean {
		if (this.disposed) return false;
		const ctx = this.ensureContext();
		if (ctx == null) return false;
		if (ctx.state !== 'running') {
			void this.safeResume(ctx);
		}
		return true;
	}

	// Authentic IBM PC Speaker (Intel 8254 PIT) square wave through a gentle
	// speaker-cone bandpass filter, routed into the persistent master GainNode.
	// Reserved strictly for hardware PC speaker beeps (MessageBeep(0xFFFFFFFF)
	// and console BEL), never used as a substitute for Windows PCM .wav events.
	playPcSpeakerBeep(freqHz = 750, durationMs = 120): boolean {
		if (this.disposed || this.muted || this.volume <= 0) return false;

		const ctx = this.ensureContext();
		if (ctx == null || this.masterGain == null) return false;

		if (ctx.state === 'running') {
			return this.schedulePcSpeakerBeep(ctx, freqHz, durationMs);
		}

		// Defer scheduling until autoplay/gesture resume succeeds so suspended
		// AudioContexts (e.g. Firefox autoplay policy) never queue delayed bursts
		// or leak unended oscillators.
		void this.safeResume(ctx).then((resumed) => {
			if (!resumed || this.disposed || this.muted || this.volume <= 0) return;
			if (this.ctx !== ctx || this.masterGain == null) return;
			this.schedulePcSpeakerBeep(ctx, freqHz, durationMs);
		});
		return true;
	}

	private schedulePcSpeakerBeep(ctx: AudioContext, freqHz: number, durationMs: number): boolean {
		if (this.masterGain == null) return false;

		const freq = clampPitFrequency(freqHz);
		const durationSec = clampBeepDurationMs(durationMs) / 1000;

		try {
			const now = ctx.currentTime;
			const osc = ctx.createOscillator();
			const coneFilter = ctx.createBiquadFilter();
			const envGain = ctx.createGain();

			osc.type = 'square';
			osc.frequency.setValueAtTime(freq, now);

			// Small internal chassis speaker cone bandpass characteristics.
			coneFilter.type = 'bandpass';
			coneFilter.frequency.setValueAtTime(Math.min(Math.max(freq * 1.15, 700), 2600), now);
			coneFilter.Q.setValueAtTime(0.85, now);

			const attack = Math.min(0.004, durationSec * 0.15);
			const release = Math.min(0.008, durationSec * 0.25);
			const peakGain = 0.28;
			const stopAt = now + durationSec;

			envGain.gain.setValueAtTime(0.0001, now);
			envGain.gain.linearRampToValueAtTime(peakGain, now + attack);
			envGain.gain.setValueAtTime(peakGain, Math.max(now + attack, stopAt - release));
			envGain.gain.exponentialRampToValueAtTime(0.0001, stopAt);

			osc.connect(coneFilter);
			coneFilter.connect(envGain);
			envGain.connect(this.masterGain);

			this.activeOscillators.add(osc);
			osc.onended = () => {
				this.activeOscillators.delete(osc);
				try {
					osc.disconnect();
					coneFilter.disconnect();
					envGain.disconnect();
				} catch {
					// Ignore already-disconnected nodes.
				}
			};

			osc.start(now);
			osc.stop(stopAt + 0.005);
			return true;
		} catch {
			return false;
		}
	}

	play(editionId: WinAudioEditionId | string, event: WinSoundEvent): boolean {
		if (this.disposed || this.muted || this.volume <= 0) return false;

		if (event === 'pcSpeakerBeep') {
			return this.playPcSpeakerBeep();
		}

		const url = getWinSoundUrl(editionId, event);
		if (url == null || this.failedUrls.has(url)) return false;

		const ctx = this.ensureContext();
		if (ctx != null && this.masterGain != null && typeof fetch === 'function') {
			const cached = this.decodedBuffers.get(url);
			if (cached != null) {
				if (ctx.state === 'running') {
					this.playBuffer(ctx, cached);
				} else {
					void this.safeResume(ctx).then((resumed) => {
						if (!resumed || this.disposed || this.muted || this.volume <= 0) return;
						if (this.ctx !== ctx || this.masterGain == null) return;
						this.playBuffer(ctx, cached);
					});
				}
				return true;
			}

			// Preload/decode the WAV even while suspended so subsequent gesture-unlocked
			// sounds play immediately, but only start playback once the context is running.
			const resumePromise = this.safeResume(ctx);
			const loadPromise = this.loadBuffer(ctx, url);
			void Promise.all([resumePromise, loadPromise]).then(([resumed, buffer]) => {
				if (!resumed || buffer == null || this.disposed || this.muted || this.volume <= 0) return;
				if (this.ctx !== ctx || this.masterGain == null) return;
				this.playBuffer(ctx, buffer);
			});
			return true;
		}

		return this.playHtmlAudio(url);
	}

	dispose(): void {
		this.disposed = true;

		for (const source of this.activeSources) {
			try {
				source.stop();
				source.disconnect();
			} catch {
				// Ignore nodes that have already stopped.
			}
		}
		this.activeSources.clear();

		for (const osc of this.activeOscillators) {
			try {
				osc.stop();
				osc.disconnect();
			} catch {
				// Ignore oscillators that have already stopped.
			}
		}
		this.activeOscillators.clear();

		for (const el of this.activeElements) {
			try {
				el.pause();
				el.src = '';
			} catch {
				// Ignore already-released elements.
			}
		}
		this.activeElements.clear();

		this.decodedBuffers.clear();
		this.inflightLoads.clear();
		this.failedUrls.clear();

		if (this.ctx == null) return;
		const ctx = this.ctx;
		this.ctx = null;
		this.masterGain = null;
		try {
			const closePromise = ctx.close?.();
			if (closePromise != null && typeof closePromise.catch === 'function') {
				closePromise.catch(() => {
					// Ignore close errors on already-closed contexts.
				});
			}
		} catch {
			// Ignore synchronous close errors on restricted or mocked contexts.
		}
	}

	private safeResume(ctx: AudioContext): Promise<boolean> {
		if (this.disposed || ctx.state === 'closed') return Promise.resolve(false);
		if (ctx.state === 'running') return Promise.resolve(true);
		const isRunningNow = (): boolean => (ctx as { state: AudioContextState }).state === 'running';
		try {
			const resumePromise = ctx.resume?.();
			if (resumePromise != null && typeof resumePromise.then === 'function') {
				return Promise.resolve(resumePromise).then(
					() => !this.disposed && this.ctx === ctx && isRunningNow(),
					() => false,
				);
			}
			return Promise.resolve(!this.disposed && this.ctx === ctx && isRunningNow());
		} catch {
			// Autoplay policies or restricted contexts may throw synchronously.
			return Promise.resolve(false);
		}
	}

	private ensureContext(): AudioContext | null {
		if (this.disposed) return null;
		if (this.ctx != null) {
			if (this.ctx.state !== 'closed') return this.ctx;
			this.ctx = null;
			this.masterGain = null;
		}
		if (this.unavailable) return null;

		const Ctor = resolveAudioContextCtor();
		if (Ctor == null) {
			this.unavailable = true;
			return null;
		}

		try {
			const ctx = new Ctor();
			const masterGain = ctx.createGain();
			masterGain.gain.value = this.computeLinearGain();
			masterGain.connect(ctx.destination);

			this.ctx = ctx;
			this.masterGain = masterGain;
			return ctx;
		} catch {
			// Headless runtimes or strict browser policies can throw on AudioContext construction.
			this.unavailable = true;
			return null;
		}
	}

	private computeLinearGain(): number {
		if (this.muted || this.volume <= 0) return 0;
		return this.volume * this.volume;
	}

	private syncMasterGain(): void {
		const target = this.computeLinearGain();
		if (this.ctx != null && this.masterGain != null && this.ctx.state !== 'closed') {
			try {
				const now = this.ctx.currentTime;
				this.masterGain.gain.cancelScheduledValues(now);
				this.masterGain.gain.setTargetAtTime(target, now, 0.015);
			} catch {
				// Ignore gain scheduling errors on restricted or closed contexts.
			}
		}
		for (const el of this.activeElements) {
			el.volume = target;
		}
	}

	private loadBuffer(ctx: AudioContext, url: string): Promise<AudioBuffer | null> {
		const existing = this.inflightLoads.get(url);
		if (existing != null) return existing;

		const promise = Promise.resolve()
			.then(() => fetch(url))
			.then((res) => {
				if (!res.ok) throw new Error(`HTTP ${res.status}`);
				return res.arrayBuffer();
			})
			.then((bytes) => ctx.decodeAudioData(bytes.slice(0)))
			.then((buffer) => {
				if (!this.disposed && this.ctx === ctx) {
					this.decodedBuffers.set(url, buffer);
				}
				return buffer;
			})
			.catch(() => {
				if (!this.disposed && this.ctx === ctx) {
					this.failedUrls.add(url);
				}
				return null;
			})
			.finally(() => {
				this.inflightLoads.delete(url);
			});

		this.inflightLoads.set(url, promise);
		return promise;
	}

	private playBuffer(ctx: AudioContext, buffer: AudioBuffer): void {
		if (this.masterGain == null) return;
		try {
			const source = ctx.createBufferSource();
			source.buffer = buffer;
			source.connect(this.masterGain);
			this.activeSources.add(source);
			source.onended = () => {
				this.activeSources.delete(source);
				try {
					source.disconnect();
				} catch {
					// Ignore already-disconnected nodes.
				}
			};
			source.start(0);
		} catch {
			// Ignore playback errors on closed or restricted contexts.
		}
	}

	private playHtmlAudio(url: string): boolean {
		if (typeof Audio !== 'function') return false;
		try {
			const el = new Audio(url);
			el.volume = this.computeLinearGain();
			this.activeElements.add(el);
			const cleanup = (): void => {
				this.activeElements.delete(el);
			};
			el.addEventListener('ended', cleanup, { once: true });
			el.addEventListener('error', cleanup, { once: true });
			const playPromise = el.play();
			if (playPromise != null && typeof playPromise.catch === 'function') {
				playPromise.catch(() => {
					cleanup();
				});
			}
			return true;
		} catch {
			return false;
		}
	}
}

export const winSystemAudio = new WinSystemAudio();
