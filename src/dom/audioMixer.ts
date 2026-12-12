// Desktop-wide audio mixer (xfce4-pulseaudio-plugin counterpart).
// Keeps a persisted master volume (0 to 100) and mute flag, synchronizes
// registered Web Audio GainNodes (such as JavaAudioOutput) and DOM media
// elements, and handles hardware volume media keys.

const STORAGE_KEY = 'vibeos.audio.mixer.v1';

export interface AudioMixerState {
	volume: number;
	muted: boolean;
	streams: number;
}

type MixerListener = (state: AudioMixerState) => void;

interface AttachedGain {
	ctx: AudioContext;
	gain: GainNode;
	label: string;
}

let volume = 100;
let muted = false;
let mediaSyncInstalled = false;
const listeners = new Set<MixerListener>();
const gains = new Set<AttachedGain>();

const clampVolume = (value: number): number => Math.max(0, Math.min(100, Math.round(value)));

const loadPersisted = (): void => {
	try {
		const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
		if (!raw) return;
		const parsed = JSON.parse(raw) as { volume?: unknown; muted?: unknown } | null;
		if (!parsed || typeof parsed !== 'object') return;
		if (typeof parsed.volume === 'number' && Number.isFinite(parsed.volume)) volume = clampVolume(parsed.volume);
		if (typeof parsed.muted === 'boolean') muted = parsed.muted;
	} catch {
		/* storage unavailable */
	}
};

const savePersisted = (): void => {
	try {
		globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify({ volume, muted }));
	} catch {
		/* storage unavailable */
	}
};

loadPersisted();

export const effectiveGain = (): number => (muted ? 0 : volume / 100);

const pruneClosedGains = (): void => {
	for (const entry of [...gains]) {
		if (entry.ctx.state === 'closed') gains.delete(entry);
	}
};

const applyToMediaElements = (): void => {
	if (typeof document === 'undefined') return;
	const level = volume / 100;
	for (const media of document.querySelectorAll<HTMLMediaElement>('audio, video')) {
		try {
			media.volume = level;
			media.muted = muted;
		} catch {
			/* element may reject volume writes on restricted platforms */
		}
	}
};

const applyToGains = (): void => {
	pruneClosedGains();
	const target = effectiveGain();
	for (const entry of gains) {
		try {
			const now = entry.ctx.currentTime;
			entry.gain.gain.setTargetAtTime(target, now, 0.015);
		} catch {
			try {
				entry.gain.gain.value = target;
			} catch {
				/* disconnected node */
			}
		}
	}
};

export const activeAudioStreamCount = (): number => {
	pruneClosedGains();
	let count = gains.size;
	if (typeof document !== 'undefined') {
		for (const media of document.querySelectorAll<HTMLMediaElement>('audio, video')) {
			if (!media.paused && !media.ended) count++;
		}
	}
	return count;
};

export const getAudioMixerState = (): AudioMixerState => ({
	volume,
	muted,
	streams: activeAudioStreamCount(),
});

const emit = (): void => {
	applyToGains();
	applyToMediaElements();
	const snapshot = getAudioMixerState();
	for (const listener of [...listeners]) {
		try {
			listener(snapshot);
		} catch {
			/* one failing listener must not block others */
		}
	}
};

export const getVolume = (): number => volume;
export const isMuted = (): boolean => muted;

export const setVolume = (next: number): void => {
	if (!Number.isFinite(next)) return;
	const clamped = clampVolume(next);
	const unmuteOnRaise = muted && clamped > 0 && clamped !== volume;
	if (clamped === volume && !unmuteOnRaise) return;
	volume = clamped;
	if (unmuteOnRaise) muted = false;
	savePersisted();
	emit();
};

export const adjustVolume = (delta: number): void => {
	setVolume(volume + delta);
};

export const setMuted = (next: boolean): void => {
	if (muted === next) return;
	muted = next;
	savePersisted();
	emit();
};

export const toggleMute = (): boolean => {
	setMuted(!muted);
	return muted;
};

export const onAudioMixerChange = (listener: MixerListener): (() => void) => {
	listeners.add(listener);
	return () => listeners.delete(listener);
};

export const attachAudioGain = (ctx: AudioContext, gain: GainNode, label = 'Web Audio'): (() => void) => {
	const entry: AttachedGain = { ctx, gain, label };
	gains.add(entry);
	try {
		gain.gain.value = effectiveGain();
	} catch {
		/* ignored */
	}
	emit();
	return () => {
		gains.delete(entry);
		emit();
	};
};

export const volumeIconFor = (level: number, isAudioMuted: boolean): string => {
	if (isAudioMuted || level <= 0) return 'status/16/audio-volume-muted.png';
	if (level < 34) return 'status/16/audio-volume-low.png';
	if (level < 67) return 'status/16/audio-volume-medium.png';
	return 'status/16/audio-volume-high.png';
};

export const installAudioMixerSync = (): void => {
	if (mediaSyncInstalled || typeof document === 'undefined') return;
	mediaSyncInstalled = true;
	applyToMediaElements();

	if (typeof MutationObserver === 'function' && document.body) {
		const observer = new MutationObserver((records) => {
			for (const record of records) {
				for (const node of record.addedNodes) {
					if (node instanceof HTMLMediaElement) {
						node.volume = volume / 100;
						node.muted = muted;
					} else if (node instanceof HTMLElement && node.querySelector('audio, video')) {
						applyToMediaElements();
						return;
					}
				}
			}
		});
		observer.observe(document.body, { childList: true, subtree: true });
	}

	window.addEventListener('keydown', (event) => {
		if (event.key !== 'AudioVolumeUp' && event.key !== 'AudioVolumeDown' && event.key !== 'AudioVolumeMute') return;
		event.preventDefault();
		if (event.key === 'AudioVolumeMute') toggleMute();
		else if (event.key === 'AudioVolumeUp') adjustVolume(5);
		else adjustVolume(-5);
	});

	(window as unknown as { __vibeAudioMixer?: unknown }).__vibeAudioMixer = {
		getVolume,
		setVolume,
		adjustVolume,
		isMuted,
		setMuted,
		toggleMute,
		effectiveGain,
		getState: getAudioMixerState,
		attachGain: attachAudioGain,
		subscribe: onAudioMixerChange,
	};
};
