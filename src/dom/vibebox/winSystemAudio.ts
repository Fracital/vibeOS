// Zero-dependency Web Audio API synthesizer for Windows system sounds across eras
// (win95, win98, win2k, winxp, win7, win10, win11). Gracefully no-ops in SSR or
// headless environments where AudioContext is unavailable.

export type WinAudioEditionId =
	| 'win95'
	| 'win98'
	| 'win2k'
	| 'winxp'
	| 'win7'
	| 'win10'
	| 'win11';

export type WinSoundEvent =
	| 'startup'
	| 'shutdown'
	| 'exclamation'
	| 'critical'
	| 'asterisk'
	| 'ding'
	| 'notify'
	| 'deviceConnect'
	| 'deviceDisconnect'
	| 'recycle'
	| 'menuPopup';

export interface WinSystemAudioOptions {
	volume?: number;
	muted?: boolean;
}

interface AudioContextHost {
	AudioContext?: typeof AudioContext;
	webkitAudioContext?: typeof AudioContext;
}

interface HarmonicPartial {
	readonly ratio: number;
	readonly gain: number;
	readonly decayRatio?: number;
	readonly type?: OscillatorType;
}

interface VoiceSpec {
	readonly freq: number;
	readonly freqEnd?: number;
	readonly start: number;
	readonly duration: number;
	readonly gain: number;
	readonly type: OscillatorType;
	readonly detune?: number;
	readonly attack?: number;
	readonly decay?: number;
	readonly sustain?: number;
	readonly release?: number;
	readonly filterFreq?: number;
	readonly filterEnd?: number;
	readonly filterType?: BiquadFilterType;
	readonly filterQ?: number;
	readonly pan?: number;
	readonly reverb?: number;
	readonly harmonics?: readonly HarmonicPartial[];
}

interface NoiseSpec {
	readonly start: number;
	readonly duration: number;
	readonly gain: number;
	readonly filterFreq: number;
	readonly filterType: BiquadFilterType;
	readonly filterQ?: number;
	readonly attack?: number;
	readonly pan?: number;
	readonly reverb?: number;
}

interface SoundPatch {
	readonly voices?: readonly VoiceSpec[];
	readonly noises?: readonly NoiseSpec[];
}

type EraSoundBank = Readonly<Record<WinSoundEvent, SoundPatch>>;

const MIN_GAIN = 0.0001;
const REVERB_DURATION_SEC = 0.85;
const NOISE_DURATION_SEC = 1.0;

// map loose edition strings (for example "xp", "windows-11", "vista") onto the seven canonical eras
export function normalizeWinAudioEdition(editionId: string | null | undefined): WinAudioEditionId {
	if (editionId == null || editionId === '') return 'win10';
	const raw = editionId.trim().toLowerCase();
	if (
		raw === 'win95' ||
		raw === 'win98' ||
		raw === 'win2k' ||
		raw === 'winxp' ||
		raw === 'win7' ||
		raw === 'win10' ||
		raw === 'win11'
	) {
		return raw;
	}
	if (raw.includes('11')) return 'win11';
	if (raw.includes('10') || raw.includes('81') || raw.includes('8.1') || raw.includes('win8')) {
		return 'win10';
	}
	if (raw.includes('7') || raw.includes('vista')) return 'win7';
	if (raw.includes('xp')) return 'winxp';
	if (raw.includes('2k') || raw.includes('2000') || raw.includes('me')) return 'win2k';
	if (raw.includes('98')) return 'win98';
	if (raw.includes('95') || raw.includes('nt') || raw.includes('31') || raw.includes('3.1')) {
		return 'win95';
	}
	return 'win10';
}

function clampVolume(volume: number): number {
	if (!Number.isFinite(volume)) return 100;
	if (volume < 0) return 0;
	if (volume > 100) return 100;
	return volume;
}

function resolveAudioContextCtor(): (typeof AudioContext) | null {
	if (typeof globalThis === 'undefined') return null;
	const host = globalThis as unknown as AudioContextHost;
	const ctor = host.AudioContext ?? host.webkitAudioContext ?? null;
	return typeof ctor === 'function' ? ctor : null;
}

// musical note helper in Hz for readable multi-voice chord definitions
const N = {
	D2: 73.42,
	Eb2: 77.78,
	E2: 82.41,
	F2: 87.31,
	G2: 98.0,
	Ab2: 103.83,
	A2: 110.0,
	Bb2: 116.54,
	B2: 123.47,
	C3: 130.81,
	Db3: 138.59,
	D3: 146.83,
	Eb3: 155.56,
	E3: 164.81,
	F3: 174.61,
	Fs3: 185.0,
	G3: 196.0,
	Ab3: 207.65,
	A3: 220.0,
	Bb3: 233.08,
	B3: 246.94,
	C4: 261.63,
	Cs4: 277.18,
	D4: 293.66,
	Eb4: 311.13,
	E4: 329.63,
	F4: 349.23,
	Fs4: 369.99,
	G4: 392.0,
	Ab4: 415.3,
	A4: 440.0,
	Bb4: 466.16,
	B4: 493.88,
	C5: 523.25,
	Cs5: 554.37,
	D5: 587.33,
	Eb5: 622.25,
	E5: 659.25,
	F5: 698.46,
	Fs5: 739.99,
	G5: 783.99,
	Ab5: 830.61,
	A5: 880.0,
	Bb5: 932.33,
	B5: 987.77,
	C6: 1046.5,
	Cs6: 1108.73,
	D6: 1174.66,
	Eb6: 1244.51,
	E6: 1318.51,
	Fs6: 1479.98,
} as const;

const BELL_HARMONICS: readonly HarmonicPartial[] = [
	{ ratio: 2.0, gain: 0.32, decayRatio: 0.65, type: 'sine' },
	{ ratio: 3.0, gain: 0.14, decayRatio: 0.45, type: 'sine' },
	{ ratio: 4.02, gain: 0.06, decayRatio: 0.3, type: 'sine' },
];

const RHODES_HARMONICS: readonly HarmonicPartial[] = [
	{ ratio: 2.0, gain: 0.25, decayRatio: 0.7, type: 'sine' },
	{ ratio: 3.0, gain: 0.09, decayRatio: 0.4, type: 'sine' },
	{ ratio: 7.0, gain: 0.05, decayRatio: 0.12, type: 'sine' },
];

const GLASS_HARMONICS: readonly HarmonicPartial[] = [
	{ ratio: 2.0, gain: 0.28, decayRatio: 0.8, type: 'sine' },
	{ ratio: 2.998, gain: 0.16, decayRatio: 0.6, type: 'sine' },
	{ ratio: 5.01, gain: 0.07, decayRatio: 0.35, type: 'sine' },
];

const MARIMBA_HARMONICS: readonly HarmonicPartial[] = [
	{ ratio: 4.0, gain: 0.18, decayRatio: 0.22, type: 'sine' },
	{ ratio: 2.0, gain: 0.08, decayRatio: 0.45, type: 'triangle' },
];

const KALIMBA_HARMONICS: readonly HarmonicPartial[] = [
	{ ratio: 2.0, gain: 0.2, decayRatio: 0.55, type: 'sine' },
	{ ratio: 3.98, gain: 0.09, decayRatio: 0.25, type: 'sine' },
];

function makeRecycleNoises(baseGain: number, centerHz: number): readonly NoiseSpec[] {
	return [
		{ start: 0.0, duration: 0.065, gain: baseGain, filterFreq: centerHz, filterType: 'bandpass', filterQ: 1.8, attack: 0.004, pan: -0.15 },
		{ start: 0.055, duration: 0.085, gain: baseGain * 1.15, filterFreq: centerHz * 1.25, filterType: 'bandpass', filterQ: 2.1, attack: 0.005, pan: 0.15 },
		{ start: 0.12, duration: 0.075, gain: baseGain * 0.75, filterFreq: centerHz * 0.85, filterType: 'bandpass', filterQ: 1.6, attack: 0.006, pan: 0.0 },
	];
}

function makeMenuClick(freq: number, gain: number): SoundPatch {
	return {
		voices: [
			{ freq, freqEnd: freq * 0.65, start: 0, duration: 0.024, gain, type: 'triangle', attack: 0.002, decay: 0.015, sustain: 0.05, release: 0.007 },
		],
		noises: [
			{ start: 0, duration: 0.014, gain: gain * 0.45, filterFreq: freq * 2.2, filterType: 'highpass', attack: 0.001 },
		],
	};
}

const WIN95_BANK: EraSoundBank = {
	startup: {
		voices: [
			// warm analog Eb/Abmaj9 pad swell inspired by the 1995 startup chord
			{ freq: N.Eb3, start: 0.0, duration: 2.1, gain: 0.16, type: 'sawtooth', detune: -6, attack: 0.28, sustain: 0.65, release: 0.85, filterFreq: 950, filterType: 'lowpass', pan: -0.25, reverb: 0.55 },
			{ freq: N.Bb3, start: 0.06, duration: 2.0, gain: 0.14, type: 'sawtooth', detune: 5, attack: 0.3, sustain: 0.6, release: 0.8, filterFreq: 1100, filterType: 'lowpass', pan: 0.25, reverb: 0.55 },
			{ freq: N.F4, start: 0.12, duration: 1.7, gain: 0.12, type: 'triangle', attack: 0.12, sustain: 0.5, release: 0.7, harmonics: BELL_HARMONICS, pan: -0.15, reverb: 0.6 },
			{ freq: N.G4, start: 0.28, duration: 1.65, gain: 0.13, type: 'triangle', attack: 0.1, sustain: 0.5, release: 0.7, harmonics: BELL_HARMONICS, pan: 0.15, reverb: 0.6 },
			{ freq: N.Ab3, start: 0.52, duration: 1.85, gain: 0.16, type: 'sawtooth', detune: -4, attack: 0.22, sustain: 0.6, release: 0.9, filterFreq: 1200, filterType: 'lowpass', reverb: 0.6 },
			{ freq: N.C5, start: 0.56, duration: 1.75, gain: 0.14, type: 'sine', attack: 0.04, decay: 0.35, sustain: 0.4, release: 0.85, harmonics: BELL_HARMONICS, pan: -0.2, reverb: 0.65 },
			{ freq: N.Eb5, start: 0.82, duration: 1.6, gain: 0.15, type: 'sine', attack: 0.04, decay: 0.4, sustain: 0.38, release: 0.9, harmonics: BELL_HARMONICS, pan: 0.2, reverb: 0.7 },
		],
	},
	shutdown: {
		voices: [
			{ freq: N.Eb5, start: 0.0, duration: 0.34, gain: 0.16, type: 'triangle', attack: 0.015, sustain: 0.35, release: 0.18, harmonics: BELL_HARMONICS, reverb: 0.4 },
			{ freq: N.C5, start: 0.2, duration: 0.34, gain: 0.15, type: 'triangle', attack: 0.015, sustain: 0.35, release: 0.18, harmonics: BELL_HARMONICS, reverb: 0.4 },
			{ freq: N.Bb4, start: 0.4, duration: 0.38, gain: 0.15, type: 'triangle', attack: 0.015, sustain: 0.35, release: 0.22, harmonics: BELL_HARMONICS, reverb: 0.45 },
			{ freq: N.Ab4, start: 0.62, duration: 0.78, gain: 0.17, type: 'sine', attack: 0.02, sustain: 0.4, release: 0.48, harmonics: BELL_HARMONICS, reverb: 0.5 },
			{ freq: N.Eb3, start: 0.62, duration: 0.85, gain: 0.14, type: 'triangle', attack: 0.05, sustain: 0.45, release: 0.5, filterFreq: 900, filterType: 'lowpass', reverb: 0.45 },
		],
	},
	exclamation: {
		voices: [
			{ freq: N.F4, start: 0, duration: 0.32, gain: 0.18, type: 'sawtooth', attack: 0.008, decay: 0.12, sustain: 0.3, release: 0.16, filterFreq: 1800, filterType: 'lowpass', reverb: 0.25 },
			{ freq: N.A4, start: 0.01, duration: 0.32, gain: 0.16, type: 'sawtooth', attack: 0.008, decay: 0.12, sustain: 0.3, release: 0.16, filterFreq: 2000, filterType: 'lowpass', reverb: 0.25 },
			{ freq: N.C5, start: 0.02, duration: 0.35, gain: 0.16, type: 'triangle', attack: 0.008, decay: 0.14, sustain: 0.25, release: 0.18, harmonics: BELL_HARMONICS, reverb: 0.3 },
		],
	},
	critical: {
		voices: [
			{ freq: N.G2, start: 0, duration: 0.22, gain: 0.24, type: 'sawtooth', attack: 0.005, decay: 0.09, sustain: 0.25, release: 0.1, filterFreq: 520, filterType: 'lowpass' },
			{ freq: N.Db3, start: 0, duration: 0.22, gain: 0.18, type: 'square', attack: 0.005, decay: 0.09, sustain: 0.2, release: 0.1, filterFreq: 680, filterType: 'lowpass' },
			{ freq: N.G3, start: 0.11, duration: 0.24, gain: 0.16, type: 'sawtooth', attack: 0.005, decay: 0.1, sustain: 0.2, release: 0.12, filterFreq: 750, filterType: 'lowpass' },
		],
	},
	asterisk: {
		voices: [
			{ freq: N.C5, start: 0, duration: 0.28, gain: 0.18, type: 'sine', attack: 0.006, decay: 0.12, sustain: 0.2, release: 0.14, harmonics: BELL_HARMONICS, reverb: 0.25 },
			{ freq: N.G5, start: 0.04, duration: 0.24, gain: 0.11, type: 'sine', attack: 0.006, decay: 0.1, sustain: 0.18, release: 0.12, reverb: 0.25 },
		],
	},
	ding: {
		voices: [
			{ freq: N.A5, start: 0, duration: 0.34, gain: 0.2, type: 'sine', attack: 0.004, decay: 0.16, sustain: 0.15, release: 0.16, harmonics: BELL_HARMONICS, reverb: 0.28 },
		],
	},
	notify: {
		voices: [
			{ freq: N.E5, start: 0, duration: 0.16, gain: 0.16, type: 'triangle', attack: 0.006, decay: 0.08, sustain: 0.2, release: 0.06, reverb: 0.22 },
			{ freq: N.B5, start: 0.11, duration: 0.26, gain: 0.16, type: 'sine', attack: 0.006, decay: 0.12, sustain: 0.2, release: 0.12, harmonics: BELL_HARMONICS, reverb: 0.28 },
		],
	},
	deviceConnect: {
		voices: [
			{ freq: N.C5, start: 0, duration: 0.12, gain: 0.16, type: 'triangle', attack: 0.005, sustain: 0.3, release: 0.05 },
			{ freq: N.G5, start: 0.09, duration: 0.2, gain: 0.17, type: 'triangle', attack: 0.005, sustain: 0.3, release: 0.1, reverb: 0.2 },
		],
	},
	deviceDisconnect: {
		voices: [
			{ freq: N.G5, start: 0, duration: 0.12, gain: 0.16, type: 'triangle', attack: 0.005, sustain: 0.3, release: 0.05 },
			{ freq: N.C5, start: 0.09, duration: 0.2, gain: 0.17, type: 'triangle', attack: 0.005, sustain: 0.3, release: 0.1, reverb: 0.2 },
		],
	},
	recycle: {
		noises: makeRecycleNoises(0.16, 2200),
	},
	menuPopup: makeMenuClick(980, 0.08),
};

const WIN98_BANK: EraSoundBank = {
	startup: {
		voices: [
			{ freq: N.C3, start: 0.0, duration: 2.0, gain: 0.16, type: 'triangle', detune: -5, attack: 0.2, sustain: 0.6, release: 0.8, filterFreq: 1100, filterType: 'lowpass', pan: -0.2, reverb: 0.55 },
			{ freq: N.G3, start: 0.05, duration: 1.95, gain: 0.14, type: 'triangle', detune: 5, attack: 0.2, sustain: 0.55, release: 0.8, filterFreq: 1300, filterType: 'lowpass', pan: 0.2, reverb: 0.55 },
			{ freq: N.G4, start: 0.12, duration: 0.6, gain: 0.14, type: 'sine', attack: 0.015, decay: 0.22, sustain: 0.25, release: 0.3, harmonics: BELL_HARMONICS, pan: -0.25, reverb: 0.6 },
			{ freq: N.B4, start: 0.28, duration: 0.65, gain: 0.14, type: 'sine', attack: 0.015, decay: 0.24, sustain: 0.25, release: 0.32, harmonics: BELL_HARMONICS, pan: 0.0, reverb: 0.6 },
			{ freq: N.D5, start: 0.44, duration: 0.7, gain: 0.15, type: 'sine', attack: 0.015, decay: 0.25, sustain: 0.28, release: 0.35, harmonics: BELL_HARMONICS, pan: 0.25, reverb: 0.65 },
			{ freq: N.E5, start: 0.64, duration: 1.35, gain: 0.15, type: 'sine', attack: 0.02, decay: 0.35, sustain: 0.35, release: 0.75, harmonics: GLASS_HARMONICS, pan: -0.15, reverb: 0.65 },
			{ freq: N.C6, start: 0.78, duration: 1.25, gain: 0.13, type: 'sine', attack: 0.02, decay: 0.38, sustain: 0.3, release: 0.75, harmonics: GLASS_HARMONICS, pan: 0.2, reverb: 0.7 },
		],
	},
	shutdown: {
		voices: [
			{ freq: N.G5, start: 0.0, duration: 0.32, gain: 0.15, type: 'sine', attack: 0.01, sustain: 0.3, release: 0.18, harmonics: BELL_HARMONICS, reverb: 0.45 },
			{ freq: N.E5, start: 0.18, duration: 0.34, gain: 0.15, type: 'sine', attack: 0.01, sustain: 0.3, release: 0.2, harmonics: BELL_HARMONICS, reverb: 0.45 },
			{ freq: N.D5, start: 0.36, duration: 0.38, gain: 0.15, type: 'sine', attack: 0.01, sustain: 0.3, release: 0.22, harmonics: BELL_HARMONICS, reverb: 0.48 },
			{ freq: N.C5, start: 0.56, duration: 0.8, gain: 0.17, type: 'sine', attack: 0.015, sustain: 0.35, release: 0.5, harmonics: BELL_HARMONICS, reverb: 0.52 },
			{ freq: N.C3, start: 0.56, duration: 0.85, gain: 0.13, type: 'triangle', attack: 0.04, sustain: 0.4, release: 0.5, reverb: 0.45 },
		],
	},
	exclamation: {
		voices: [
			{ freq: N.D4, start: 0, duration: 0.3, gain: 0.16, type: 'triangle', attack: 0.008, decay: 0.12, sustain: 0.25, release: 0.15, harmonics: RHODES_HARMONICS, reverb: 0.28 },
			{ freq: N.A4, start: 0.015, duration: 0.3, gain: 0.15, type: 'triangle', attack: 0.008, decay: 0.12, sustain: 0.25, release: 0.15, harmonics: BELL_HARMONICS, reverb: 0.28 },
			{ freq: N.Fs5, start: 0.03, duration: 0.32, gain: 0.13, type: 'sine', attack: 0.008, decay: 0.14, sustain: 0.2, release: 0.16, reverb: 0.3 },
		],
	},
	critical: {
		voices: [
			{ freq: N.F2, start: 0, duration: 0.24, gain: 0.24, type: 'sawtooth', attack: 0.005, decay: 0.1, sustain: 0.25, release: 0.11, filterFreq: 480, filterType: 'lowpass' },
			{ freq: N.B2, start: 0, duration: 0.24, gain: 0.17, type: 'triangle', attack: 0.005, decay: 0.1, sustain: 0.2, release: 0.11, filterFreq: 640, filterType: 'lowpass' },
			{ freq: N.F3, start: 0.08, duration: 0.26, gain: 0.15, type: 'sawtooth', attack: 0.006, decay: 0.1, sustain: 0.2, release: 0.12, filterFreq: 720, filterType: 'lowpass' },
		],
	},
	asterisk: {
		voices: [
			{ freq: N.D5, start: 0, duration: 0.26, gain: 0.17, type: 'sine', attack: 0.005, decay: 0.12, sustain: 0.18, release: 0.12, harmonics: BELL_HARMONICS, reverb: 0.28 },
			{ freq: N.A5, start: 0.035, duration: 0.24, gain: 0.12, type: 'sine', attack: 0.005, decay: 0.11, sustain: 0.15, release: 0.12, reverb: 0.3 },
		],
	},
	ding: {
		voices: [
			{ freq: N.C6, start: 0, duration: 0.32, gain: 0.18, type: 'sine', attack: 0.004, decay: 0.15, sustain: 0.12, release: 0.15, harmonics: BELL_HARMONICS, reverb: 0.3 },
		],
	},
	notify: {
		voices: [
			{ freq: N.G4, start: 0, duration: 0.14, gain: 0.14, type: 'sine', attack: 0.006, sustain: 0.25, release: 0.06, harmonics: BELL_HARMONICS, reverb: 0.25 },
			{ freq: N.B4, start: 0.08, duration: 0.15, gain: 0.14, type: 'sine', attack: 0.006, sustain: 0.25, release: 0.07, harmonics: BELL_HARMONICS, reverb: 0.25 },
			{ freq: N.D5, start: 0.16, duration: 0.24, gain: 0.16, type: 'sine', attack: 0.006, sustain: 0.25, release: 0.12, harmonics: BELL_HARMONICS, reverb: 0.3 },
		],
	},
	deviceConnect: {
		voices: [
			{ freq: N.D5, start: 0, duration: 0.11, gain: 0.15, type: 'sine', attack: 0.005, sustain: 0.25, release: 0.05, harmonics: BELL_HARMONICS },
			{ freq: N.A5, start: 0.085, duration: 0.2, gain: 0.16, type: 'sine', attack: 0.005, sustain: 0.25, release: 0.1, harmonics: BELL_HARMONICS, reverb: 0.24 },
		],
	},
	deviceDisconnect: {
		voices: [
			{ freq: N.A5, start: 0, duration: 0.11, gain: 0.15, type: 'sine', attack: 0.005, sustain: 0.25, release: 0.05, harmonics: BELL_HARMONICS },
			{ freq: N.D5, start: 0.085, duration: 0.2, gain: 0.16, type: 'sine', attack: 0.005, sustain: 0.25, release: 0.1, harmonics: BELL_HARMONICS, reverb: 0.24 },
		],
	},
	recycle: {
		noises: makeRecycleNoises(0.15, 2500),
	},
	menuPopup: makeMenuClick(1120, 0.075),
};

const WIN2K_BANK: EraSoundBank = {
	startup: {
		voices: [
			// warm Rhodes chord cadence: Fmaj7 -> G6 -> Cmaj9
			{ freq: N.F3, start: 0.0, duration: 0.72, gain: 0.15, type: 'sine', attack: 0.025, decay: 0.22, sustain: 0.45, release: 0.3, harmonics: RHODES_HARMONICS, pan: -0.2, reverb: 0.45 },
			{ freq: N.C4, start: 0.02, duration: 0.7, gain: 0.13, type: 'sine', attack: 0.025, decay: 0.22, sustain: 0.42, release: 0.3, harmonics: RHODES_HARMONICS, pan: 0.1, reverb: 0.45 },
			{ freq: N.E4, start: 0.04, duration: 0.68, gain: 0.13, type: 'sine', attack: 0.025, decay: 0.22, sustain: 0.4, release: 0.3, harmonics: RHODES_HARMONICS, pan: 0.2, reverb: 0.45 },
			{ freq: N.A4, start: 0.06, duration: 0.66, gain: 0.13, type: 'sine', attack: 0.02, decay: 0.22, sustain: 0.38, release: 0.3, harmonics: RHODES_HARMONICS, pan: -0.1, reverb: 0.48 },
			{ freq: N.G3, start: 0.56, duration: 0.65, gain: 0.15, type: 'sine', attack: 0.025, decay: 0.22, sustain: 0.45, release: 0.28, harmonics: RHODES_HARMONICS, pan: -0.15, reverb: 0.45 },
			{ freq: N.D4, start: 0.58, duration: 0.63, gain: 0.13, type: 'sine', attack: 0.025, decay: 0.22, sustain: 0.4, release: 0.28, harmonics: RHODES_HARMONICS, pan: 0.15, reverb: 0.45 },
			{ freq: N.B4, start: 0.6, duration: 0.62, gain: 0.14, type: 'sine', attack: 0.02, decay: 0.22, sustain: 0.38, release: 0.28, harmonics: RHODES_HARMONICS, pan: 0.2, reverb: 0.48 },
			{ freq: N.C3, start: 1.08, duration: 1.35, gain: 0.17, type: 'sine', detune: -4, attack: 0.03, decay: 0.35, sustain: 0.48, release: 0.72, harmonics: RHODES_HARMONICS, pan: -0.2, reverb: 0.55 },
			{ freq: N.G3, start: 1.1, duration: 1.32, gain: 0.14, type: 'sine', detune: 4, attack: 0.03, decay: 0.35, sustain: 0.44, release: 0.7, harmonics: RHODES_HARMONICS, pan: 0.2, reverb: 0.55 },
			{ freq: N.D4, start: 1.12, duration: 1.28, gain: 0.13, type: 'sine', attack: 0.03, decay: 0.35, sustain: 0.4, release: 0.68, harmonics: RHODES_HARMONICS, pan: -0.1, reverb: 0.58 },
			{ freq: N.E4, start: 1.14, duration: 1.26, gain: 0.13, type: 'sine', attack: 0.03, decay: 0.35, sustain: 0.4, release: 0.68, harmonics: RHODES_HARMONICS, pan: 0.1, reverb: 0.58 },
			{ freq: N.B4, start: 1.16, duration: 1.24, gain: 0.13, type: 'sine', attack: 0.025, decay: 0.35, sustain: 0.38, release: 0.68, harmonics: RHODES_HARMONICS, reverb: 0.6 },
		],
	},
	shutdown: {
		voices: [
			{ freq: N.E5, start: 0.0, duration: 0.34, gain: 0.15, type: 'sine', attack: 0.015, decay: 0.14, sustain: 0.3, release: 0.16, harmonics: RHODES_HARMONICS, reverb: 0.4 },
			{ freq: N.D5, start: 0.2, duration: 0.34, gain: 0.15, type: 'sine', attack: 0.015, decay: 0.14, sustain: 0.3, release: 0.16, harmonics: RHODES_HARMONICS, reverb: 0.4 },
			{ freq: N.C5, start: 0.4, duration: 0.36, gain: 0.15, type: 'sine', attack: 0.015, decay: 0.15, sustain: 0.32, release: 0.18, harmonics: RHODES_HARMONICS, reverb: 0.45 },
			{ freq: N.G4, start: 0.62, duration: 0.8, gain: 0.16, type: 'sine', attack: 0.02, decay: 0.25, sustain: 0.36, release: 0.45, harmonics: RHODES_HARMONICS, reverb: 0.5 },
			{ freq: N.C3, start: 0.62, duration: 0.85, gain: 0.15, type: 'sine', attack: 0.03, sustain: 0.45, release: 0.48, harmonics: RHODES_HARMONICS, reverb: 0.45 },
		],
	},
	exclamation: {
		voices: [
			{ freq: N.G4, start: 0, duration: 0.32, gain: 0.16, type: 'sine', attack: 0.008, decay: 0.14, sustain: 0.25, release: 0.15, harmonics: RHODES_HARMONICS, reverb: 0.25 },
			{ freq: N.B4, start: 0.01, duration: 0.32, gain: 0.15, type: 'sine', attack: 0.008, decay: 0.14, sustain: 0.25, release: 0.15, harmonics: RHODES_HARMONICS, reverb: 0.25 },
			{ freq: N.D5, start: 0.02, duration: 0.34, gain: 0.14, type: 'sine', attack: 0.008, decay: 0.14, sustain: 0.22, release: 0.16, harmonics: RHODES_HARMONICS, reverb: 0.28 },
		],
	},
	critical: {
		voices: [
			{ freq: N.E2, start: 0, duration: 0.18, gain: 0.22, type: 'sawtooth', attack: 0.005, decay: 0.08, sustain: 0.25, release: 0.08, filterFreq: 440, filterType: 'lowpass' },
			{ freq: N.Bb2, start: 0, duration: 0.18, gain: 0.16, type: 'triangle', attack: 0.005, decay: 0.08, sustain: 0.2, release: 0.08, filterFreq: 600, filterType: 'lowpass' },
			{ freq: N.D2, start: 0.14, duration: 0.24, gain: 0.22, type: 'sawtooth', attack: 0.005, decay: 0.1, sustain: 0.25, release: 0.11, filterFreq: 420, filterType: 'lowpass' },
			{ freq: N.Ab2, start: 0.14, duration: 0.24, gain: 0.16, type: 'triangle', attack: 0.005, decay: 0.1, sustain: 0.2, release: 0.11, filterFreq: 560, filterType: 'lowpass' },
		],
	},
	asterisk: {
		voices: [
			{ freq: N.E5, start: 0, duration: 0.28, gain: 0.18, type: 'sine', attack: 0.006, decay: 0.13, sustain: 0.2, release: 0.13, harmonics: RHODES_HARMONICS, reverb: 0.25 },
		],
	},
	ding: {
		voices: [
			{ freq: N.G5, start: 0, duration: 0.34, gain: 0.18, type: 'sine', attack: 0.005, decay: 0.15, sustain: 0.18, release: 0.16, harmonics: RHODES_HARMONICS, reverb: 0.28 },
		],
	},
	notify: {
		voices: [
			{ freq: N.C5, start: 0, duration: 0.16, gain: 0.15, type: 'sine', attack: 0.008, decay: 0.08, sustain: 0.22, release: 0.06, harmonics: RHODES_HARMONICS, reverb: 0.24 },
			{ freq: N.E5, start: 0.1, duration: 0.26, gain: 0.16, type: 'sine', attack: 0.008, decay: 0.12, sustain: 0.22, release: 0.12, harmonics: RHODES_HARMONICS, reverb: 0.28 },
		],
	},
	deviceConnect: {
		voices: [
			{ freq: N.E5, start: 0, duration: 0.11, gain: 0.15, type: 'sine', attack: 0.006, sustain: 0.25, release: 0.05, harmonics: RHODES_HARMONICS },
			{ freq: N.A5, start: 0.085, duration: 0.2, gain: 0.16, type: 'sine', attack: 0.006, sustain: 0.25, release: 0.1, harmonics: RHODES_HARMONICS, reverb: 0.22 },
		],
	},
	deviceDisconnect: {
		voices: [
			{ freq: N.A5, start: 0, duration: 0.11, gain: 0.15, type: 'sine', attack: 0.006, sustain: 0.25, release: 0.05, harmonics: RHODES_HARMONICS },
			{ freq: N.E5, start: 0.085, duration: 0.2, gain: 0.16, type: 'sine', attack: 0.006, sustain: 0.25, release: 0.1, harmonics: RHODES_HARMONICS, reverb: 0.22 },
		],
	},
	recycle: {
		noises: makeRecycleNoises(0.14, 2100),
	},
	menuPopup: makeMenuClick(880, 0.07),
};

const WINXP_BANK: EraSoundBank = {
	startup: {
		voices: [
			// signature Eb major 4-note startup motif (Eb4 -> Eb5 -> Bb4 -> Ab4 -> Eb5/Bb5 shimmer)
			{ freq: N.Eb3, start: 0.0, duration: 1.95, gain: 0.15, type: 'triangle', detune: -6, attack: 0.18, sustain: 0.62, release: 0.85, filterFreq: 980, filterType: 'lowpass', pan: -0.25, reverb: 0.55 },
			{ freq: N.Bb3, start: 0.04, duration: 1.9, gain: 0.13, type: 'triangle', detune: 6, attack: 0.22, sustain: 0.58, release: 0.85, filterFreq: 1150, filterType: 'lowpass', pan: 0.25, reverb: 0.55 },
			{ freq: N.G4, start: 0.12, duration: 1.8, gain: 0.1, type: 'sine', attack: 0.28, sustain: 0.55, release: 0.8, reverb: 0.6 },
			{ freq: N.Eb4, start: 0.02, duration: 0.52, gain: 0.17, type: 'sine', attack: 0.012, decay: 0.18, sustain: 0.32, release: 0.28, harmonics: RHODES_HARMONICS, pan: -0.2, reverb: 0.5 },
			{ freq: N.Eb5, start: 0.26, duration: 0.62, gain: 0.18, type: 'sine', attack: 0.012, decay: 0.22, sustain: 0.34, release: 0.34, harmonics: BELL_HARMONICS, pan: 0.15, reverb: 0.58 },
			{ freq: N.Bb4, start: 0.56, duration: 0.6, gain: 0.17, type: 'sine', attack: 0.012, decay: 0.22, sustain: 0.32, release: 0.32, harmonics: RHODES_HARMONICS, pan: -0.15, reverb: 0.55 },
			{ freq: N.Ab4, start: 0.86, duration: 0.92, gain: 0.17, type: 'sine', attack: 0.015, decay: 0.28, sustain: 0.38, release: 0.54, harmonics: RHODES_HARMONICS, pan: 0.05, reverb: 0.6 },
			{ freq: N.Eb5, start: 1.12, duration: 1.15, gain: 0.15, type: 'sine', attack: 0.03, decay: 0.32, sustain: 0.36, release: 0.68, harmonics: GLASS_HARMONICS, pan: 0.2, reverb: 0.68 },
			{ freq: N.Bb5, start: 1.16, duration: 1.1, gain: 0.09, type: 'sine', attack: 0.04, decay: 0.35, sustain: 0.28, release: 0.65, pan: -0.2, reverb: 0.72 },
		],
	},
	shutdown: {
		voices: [
			// classic 4-note descending Eb major shutdown cadence
			{ freq: N.Ab5, start: 0.0, duration: 0.38, gain: 0.15, type: 'sine', attack: 0.012, decay: 0.15, sustain: 0.3, release: 0.18, harmonics: BELL_HARMONICS, pan: 0.15, reverb: 0.48 },
			{ freq: N.Eb5, start: 0.22, duration: 0.4, gain: 0.16, type: 'sine', attack: 0.012, decay: 0.16, sustain: 0.3, release: 0.2, harmonics: RHODES_HARMONICS, pan: -0.1, reverb: 0.48 },
			{ freq: N.Bb4, start: 0.46, duration: 0.44, gain: 0.16, type: 'sine', attack: 0.012, decay: 0.18, sustain: 0.32, release: 0.22, harmonics: RHODES_HARMONICS, pan: 0.1, reverb: 0.52 },
			{ freq: N.Eb4, start: 0.72, duration: 0.9, gain: 0.18, type: 'sine', attack: 0.018, decay: 0.28, sustain: 0.38, release: 0.52, harmonics: RHODES_HARMONICS, reverb: 0.56 },
			{ freq: N.Eb3, start: 0.72, duration: 0.95, gain: 0.14, type: 'triangle', attack: 0.04, sustain: 0.45, release: 0.55, filterFreq: 860, filterType: 'lowpass', reverb: 0.5 },
		],
	},
	exclamation: {
		voices: [
			{ freq: N.Bb3, start: 0, duration: 0.32, gain: 0.18, type: 'triangle', attack: 0.008, decay: 0.13, sustain: 0.26, release: 0.16, harmonics: RHODES_HARMONICS, reverb: 0.28 },
			{ freq: N.F4, start: 0.01, duration: 0.32, gain: 0.16, type: 'sine', attack: 0.008, decay: 0.13, sustain: 0.24, release: 0.16, harmonics: RHODES_HARMONICS, reverb: 0.28 },
			{ freq: N.D5, start: 0.02, duration: 0.34, gain: 0.14, type: 'sine', attack: 0.008, decay: 0.14, sustain: 0.22, release: 0.18, harmonics: BELL_HARMONICS, reverb: 0.3 },
		],
	},
	critical: {
		voices: [
			// classic XP Critical Stop low percussive thud
			{ freq: N.Eb2, freqEnd: N.Eb2 * 0.92, start: 0, duration: 0.26, gain: 0.26, type: 'sawtooth', attack: 0.004, decay: 0.11, sustain: 0.22, release: 0.12, filterFreq: 420, filterType: 'lowpass' },
			{ freq: N.A2, start: 0, duration: 0.24, gain: 0.18, type: 'triangle', attack: 0.004, decay: 0.1, sustain: 0.2, release: 0.11, filterFreq: 560, filterType: 'lowpass' },
			{ freq: N.Eb3, start: 0.015, duration: 0.24, gain: 0.16, type: 'triangle', attack: 0.005, decay: 0.1, sustain: 0.18, release: 0.11, filterFreq: 680, filterType: 'lowpass' },
		],
	},
	asterisk: {
		voices: [
			{ freq: N.G4, start: 0, duration: 0.26, gain: 0.17, type: 'triangle', attack: 0.006, decay: 0.12, sustain: 0.2, release: 0.12, harmonics: MARIMBA_HARMONICS, reverb: 0.24 },
			{ freq: N.C5, start: 0.015, duration: 0.28, gain: 0.15, type: 'sine', attack: 0.006, decay: 0.12, sustain: 0.2, release: 0.14, harmonics: RHODES_HARMONICS, reverb: 0.26 },
		],
	},
	ding: {
		voices: [
			{ freq: N.Eb5, start: 0, duration: 0.34, gain: 0.19, type: 'sine', attack: 0.005, decay: 0.16, sustain: 0.16, release: 0.16, harmonics: BELL_HARMONICS, reverb: 0.3 },
			{ freq: N.Bb5, start: 0.008, duration: 0.26, gain: 0.08, type: 'sine', attack: 0.005, decay: 0.12, sustain: 0.12, release: 0.12, reverb: 0.3 },
		],
	},
	notify: {
		voices: [
			{ freq: N.Bb4, start: 0, duration: 0.14, gain: 0.15, type: 'sine', attack: 0.006, decay: 0.06, sustain: 0.22, release: 0.06, harmonics: RHODES_HARMONICS, reverb: 0.22 },
			{ freq: N.Eb5, start: 0.09, duration: 0.24, gain: 0.16, type: 'sine', attack: 0.006, decay: 0.11, sustain: 0.22, release: 0.11, harmonics: BELL_HARMONICS, reverb: 0.28 },
		],
	},
	deviceConnect: {
		voices: [
			// classic XP 3-note ascending hardware insert chime
			{ freq: N.D5, start: 0.0, duration: 0.1, gain: 0.14, type: 'sine', attack: 0.004, sustain: 0.25, release: 0.04, harmonics: BELL_HARMONICS },
			{ freq: N.Fs5, start: 0.065, duration: 0.11, gain: 0.15, type: 'sine', attack: 0.004, sustain: 0.25, release: 0.05, harmonics: BELL_HARMONICS },
			{ freq: N.A5, start: 0.13, duration: 0.22, gain: 0.17, type: 'sine', attack: 0.004, sustain: 0.25, release: 0.11, harmonics: BELL_HARMONICS, reverb: 0.26 },
		],
	},
	deviceDisconnect: {
		voices: [
			// classic XP 3-note descending hardware remove chime
			{ freq: N.A5, start: 0.0, duration: 0.1, gain: 0.14, type: 'sine', attack: 0.004, sustain: 0.25, release: 0.04, harmonics: BELL_HARMONICS },
			{ freq: N.Fs5, start: 0.065, duration: 0.11, gain: 0.15, type: 'sine', attack: 0.004, sustain: 0.25, release: 0.05, harmonics: BELL_HARMONICS },
			{ freq: N.D5, start: 0.13, duration: 0.22, gain: 0.17, type: 'sine', attack: 0.004, sustain: 0.25, release: 0.11, harmonics: BELL_HARMONICS, reverb: 0.26 },
		],
	},
	recycle: {
		noises: makeRecycleNoises(0.17, 2400),
	},
	menuPopup: makeMenuClick(1040, 0.07),
};

const WIN7_BANK: EraSoundBank = {
	startup: {
		voices: [
			// Aero crystalline 4-note glass-harp motif (F#4 -> B4 -> E5 -> D#5) over shimmering B major pad
			{ freq: N.B3, start: 0.0, duration: 2.1, gain: 0.14, type: 'sine', detune: -5, attack: 0.26, sustain: 0.6, release: 0.9, reverb: 0.68 },
			{ freq: N.Fs4, start: 0.05, duration: 2.0, gain: 0.12, type: 'sine', detune: 5, attack: 0.28, sustain: 0.56, release: 0.88, pan: -0.2, reverb: 0.68 },
			{ freq: N.Fs4, start: 0.04, duration: 0.62, gain: 0.15, type: 'sine', attack: 0.01, decay: 0.22, sustain: 0.3, release: 0.34, harmonics: GLASS_HARMONICS, pan: -0.25, reverb: 0.65 },
			{ freq: N.B4, start: 0.28, duration: 0.68, gain: 0.16, type: 'sine', attack: 0.01, decay: 0.24, sustain: 0.32, release: 0.38, harmonics: GLASS_HARMONICS, pan: 0.0, reverb: 0.68 },
			{ freq: N.E5, start: 0.54, duration: 0.72, gain: 0.16, type: 'sine', attack: 0.01, decay: 0.26, sustain: 0.32, release: 0.4, harmonics: GLASS_HARMONICS, pan: 0.25, reverb: 0.72 },
			{ freq: N.Eb5, start: 0.86, duration: 1.25, gain: 0.17, type: 'sine', attack: 0.014, decay: 0.35, sustain: 0.38, release: 0.75, harmonics: GLASS_HARMONICS, pan: 0.1, reverb: 0.75 },
			{ freq: N.B5, start: 0.92, duration: 1.2, gain: 0.1, type: 'sine', attack: 0.04, decay: 0.35, sustain: 0.3, release: 0.72, pan: -0.2, reverb: 0.78 },
		],
	},
	shutdown: {
		voices: [
			{ freq: N.Eb5, start: 0.0, duration: 0.36, gain: 0.15, type: 'sine', attack: 0.012, decay: 0.16, sustain: 0.3, release: 0.18, harmonics: GLASS_HARMONICS, pan: 0.15, reverb: 0.58 },
			{ freq: N.B4, start: 0.2, duration: 0.38, gain: 0.15, type: 'sine', attack: 0.012, decay: 0.16, sustain: 0.3, release: 0.2, harmonics: GLASS_HARMONICS, pan: -0.1, reverb: 0.58 },
			{ freq: N.Fs4, start: 0.42, duration: 0.42, gain: 0.15, type: 'sine', attack: 0.012, decay: 0.18, sustain: 0.3, release: 0.22, harmonics: GLASS_HARMONICS, pan: 0.1, reverb: 0.6 },
			{ freq: N.E4, start: 0.66, duration: 0.88, gain: 0.16, type: 'sine', attack: 0.02, decay: 0.28, sustain: 0.35, release: 0.52, harmonics: GLASS_HARMONICS, reverb: 0.64 },
		],
	},
	exclamation: {
		voices: [
			{ freq: N.E5, start: 0, duration: 0.34, gain: 0.16, type: 'sine', attack: 0.006, decay: 0.15, sustain: 0.22, release: 0.16, harmonics: GLASS_HARMONICS, pan: -0.1, reverb: 0.42 },
			{ freq: N.B5, start: 0.02, duration: 0.36, gain: 0.14, type: 'sine', attack: 0.006, decay: 0.16, sustain: 0.2, release: 0.18, harmonics: GLASS_HARMONICS, pan: 0.1, reverb: 0.45 },
		],
	},
	critical: {
		voices: [
			{ freq: N.E2, start: 0, duration: 0.28, gain: 0.24, type: 'triangle', attack: 0.005, decay: 0.12, sustain: 0.22, release: 0.13, filterFreq: 480, filterType: 'lowpass', reverb: 0.25 },
			{ freq: N.Bb2, start: 0, duration: 0.28, gain: 0.17, type: 'sine', attack: 0.005, decay: 0.12, sustain: 0.2, release: 0.13, reverb: 0.28 },
			{ freq: N.E3, start: 0.02, duration: 0.3, gain: 0.14, type: 'sine', attack: 0.006, decay: 0.14, sustain: 0.18, release: 0.14, harmonics: GLASS_HARMONICS, reverb: 0.32 },
		],
	},
	asterisk: {
		voices: [
			{ freq: N.A5, start: 0, duration: 0.3, gain: 0.16, type: 'sine', attack: 0.005, decay: 0.14, sustain: 0.18, release: 0.14, harmonics: GLASS_HARMONICS, reverb: 0.4 },
			{ freq: N.E6, start: 0.015, duration: 0.24, gain: 0.08, type: 'sine', attack: 0.005, decay: 0.11, sustain: 0.12, release: 0.12, reverb: 0.45 },
		],
	},
	ding: {
		voices: [
			{ freq: N.B5, start: 0, duration: 0.36, gain: 0.17, type: 'sine', attack: 0.004, decay: 0.16, sustain: 0.16, release: 0.18, harmonics: GLASS_HARMONICS, reverb: 0.42 },
		],
	},
	notify: {
		voices: [
			{ freq: N.Fs5, start: 0, duration: 0.16, gain: 0.14, type: 'sine', attack: 0.005, decay: 0.08, sustain: 0.2, release: 0.07, harmonics: GLASS_HARMONICS, reverb: 0.38 },
			{ freq: N.B5, start: 0.09, duration: 0.28, gain: 0.15, type: 'sine', attack: 0.005, decay: 0.12, sustain: 0.2, release: 0.14, harmonics: GLASS_HARMONICS, reverb: 0.44 },
		],
	},
	deviceConnect: {
		voices: [
			{ freq: N.E5, start: 0, duration: 0.12, gain: 0.15, type: 'sine', attack: 0.005, sustain: 0.25, release: 0.05, harmonics: GLASS_HARMONICS, reverb: 0.32 },
			{ freq: N.B5, start: 0.085, duration: 0.24, gain: 0.16, type: 'sine', attack: 0.005, sustain: 0.25, release: 0.12, harmonics: GLASS_HARMONICS, reverb: 0.38 },
		],
	},
	deviceDisconnect: {
		voices: [
			{ freq: N.B5, start: 0, duration: 0.12, gain: 0.15, type: 'sine', attack: 0.005, sustain: 0.25, release: 0.05, harmonics: GLASS_HARMONICS, reverb: 0.32 },
			{ freq: N.E5, start: 0.085, duration: 0.24, gain: 0.16, type: 'sine', attack: 0.005, sustain: 0.25, release: 0.12, harmonics: GLASS_HARMONICS, reverb: 0.38 },
		],
	},
	recycle: {
		noises: makeRecycleNoises(0.14, 2800),
	},
	menuPopup: makeMenuClick(1320, 0.06),
};

const WIN10_BANK: EraSoundBank = {
	startup: {
		voices: [
			// clean modern Cmaj7 marimba + warm pad bloom
			{ freq: N.C3, start: 0.0, duration: 1.6, gain: 0.14, type: 'sine', attack: 0.15, sustain: 0.55, release: 0.72, reverb: 0.45 },
			{ freq: N.G3, start: 0.04, duration: 1.55, gain: 0.12, type: 'sine', attack: 0.16, sustain: 0.52, release: 0.7, reverb: 0.45 },
			{ freq: N.C4, start: 0.02, duration: 0.42, gain: 0.16, type: 'triangle', attack: 0.006, decay: 0.16, sustain: 0.24, release: 0.22, harmonics: MARIMBA_HARMONICS, pan: -0.2, reverb: 0.38 },
			{ freq: N.E4, start: 0.16, duration: 0.46, gain: 0.16, type: 'triangle', attack: 0.006, decay: 0.18, sustain: 0.26, release: 0.24, harmonics: MARIMBA_HARMONICS, pan: 0.0, reverb: 0.4 },
			{ freq: N.G4, start: 0.3, duration: 0.55, gain: 0.16, type: 'triangle', attack: 0.006, decay: 0.2, sustain: 0.28, release: 0.28, harmonics: MARIMBA_HARMONICS, pan: 0.2, reverb: 0.42 },
			{ freq: N.B4, start: 0.46, duration: 0.95, gain: 0.15, type: 'sine', attack: 0.01, decay: 0.28, sustain: 0.32, release: 0.56, harmonics: MARIMBA_HARMONICS, pan: -0.1, reverb: 0.48 },
			{ freq: N.C5, start: 0.62, duration: 0.95, gain: 0.16, type: 'sine', attack: 0.015, decay: 0.3, sustain: 0.34, release: 0.56, harmonics: KALIMBA_HARMONICS, pan: 0.15, reverb: 0.5 },
		],
	},
	shutdown: {
		voices: [
			{ freq: N.G4, start: 0.0, duration: 0.26, gain: 0.16, type: 'triangle', attack: 0.006, decay: 0.12, sustain: 0.22, release: 0.12, harmonics: MARIMBA_HARMONICS, reverb: 0.35 },
			{ freq: N.E4, start: 0.16, duration: 0.28, gain: 0.16, type: 'triangle', attack: 0.006, decay: 0.13, sustain: 0.22, release: 0.13, harmonics: MARIMBA_HARMONICS, reverb: 0.36 },
			{ freq: N.C4, start: 0.34, duration: 0.62, gain: 0.17, type: 'sine', attack: 0.008, decay: 0.22, sustain: 0.28, release: 0.36, harmonics: MARIMBA_HARMONICS, reverb: 0.42 },
		],
	},
	exclamation: {
		voices: [
			// classic Win10 warm double marimba alert
			{ freq: N.D5, start: 0.0, duration: 0.2, gain: 0.17, type: 'triangle', attack: 0.005, decay: 0.1, sustain: 0.18, release: 0.09, harmonics: MARIMBA_HARMONICS, reverb: 0.28 },
			{ freq: N.A4, start: 0.09, duration: 0.26, gain: 0.17, type: 'triangle', attack: 0.005, decay: 0.12, sustain: 0.2, release: 0.12, harmonics: MARIMBA_HARMONICS, reverb: 0.3 },
			{ freq: N.Fs5, start: 0.09, duration: 0.24, gain: 0.1, type: 'sine', attack: 0.005, decay: 0.1, sustain: 0.15, release: 0.11, reverb: 0.3 },
		],
	},
	critical: {
		voices: [
			{ freq: N.C3, start: 0.0, duration: 0.16, gain: 0.22, type: 'triangle', attack: 0.004, decay: 0.07, sustain: 0.22, release: 0.07, filterFreq: 520, filterType: 'lowpass' },
			{ freq: N.G3, start: 0.0, duration: 0.16, gain: 0.14, type: 'triangle', attack: 0.004, decay: 0.07, sustain: 0.18, release: 0.07, filterFreq: 680, filterType: 'lowpass' },
			{ freq: N.A2, start: 0.13, duration: 0.22, gain: 0.22, type: 'triangle', attack: 0.004, decay: 0.09, sustain: 0.22, release: 0.1, filterFreq: 480, filterType: 'lowpass' },
			{ freq: N.E3, start: 0.13, duration: 0.22, gain: 0.14, type: 'triangle', attack: 0.004, decay: 0.09, sustain: 0.18, release: 0.1, filterFreq: 620, filterType: 'lowpass' },
		],
	},
	asterisk: {
		voices: [
			{ freq: N.E5, start: 0, duration: 0.22, gain: 0.17, type: 'triangle', attack: 0.005, decay: 0.1, sustain: 0.18, release: 0.1, harmonics: MARIMBA_HARMONICS, reverb: 0.26 },
			{ freq: N.B5, start: 0.01, duration: 0.2, gain: 0.09, type: 'sine', attack: 0.005, decay: 0.09, sustain: 0.14, release: 0.09, reverb: 0.28 },
		],
	},
	ding: {
		voices: [
			{ freq: N.G5, start: 0, duration: 0.26, gain: 0.17, type: 'sine', attack: 0.004, decay: 0.12, sustain: 0.15, release: 0.12, harmonics: MARIMBA_HARMONICS, reverb: 0.28 },
		],
	},
	notify: {
		voices: [
			// classic Win10 3-note rising marimba toast notification
			{ freq: N.F5, start: 0.0, duration: 0.13, gain: 0.15, type: 'triangle', attack: 0.004, decay: 0.06, sustain: 0.18, release: 0.05, harmonics: MARIMBA_HARMONICS, reverb: 0.26 },
			{ freq: N.A5, start: 0.075, duration: 0.14, gain: 0.15, type: 'triangle', attack: 0.004, decay: 0.07, sustain: 0.18, release: 0.06, harmonics: MARIMBA_HARMONICS, reverb: 0.28 },
			{ freq: N.C6, start: 0.15, duration: 0.24, gain: 0.16, type: 'sine', attack: 0.004, decay: 0.11, sustain: 0.18, release: 0.11, harmonics: KALIMBA_HARMONICS, reverb: 0.32 },
		],
	},
	deviceConnect: {
		voices: [
			{ freq: N.G4, start: 0.0, duration: 0.09, gain: 0.14, type: 'triangle', attack: 0.004, sustain: 0.22, release: 0.04, harmonics: MARIMBA_HARMONICS },
			{ freq: N.C5, start: 0.065, duration: 0.1, gain: 0.15, type: 'triangle', attack: 0.004, sustain: 0.22, release: 0.04, harmonics: MARIMBA_HARMONICS },
			{ freq: N.E5, start: 0.13, duration: 0.2, gain: 0.16, type: 'sine', attack: 0.004, sustain: 0.22, release: 0.1, harmonics: MARIMBA_HARMONICS, reverb: 0.26 },
		],
	},
	deviceDisconnect: {
		voices: [
			{ freq: N.E5, start: 0.0, duration: 0.09, gain: 0.14, type: 'triangle', attack: 0.004, sustain: 0.22, release: 0.04, harmonics: MARIMBA_HARMONICS },
			{ freq: N.C5, start: 0.065, duration: 0.1, gain: 0.15, type: 'triangle', attack: 0.004, sustain: 0.22, release: 0.04, harmonics: MARIMBA_HARMONICS },
			{ freq: N.G4, start: 0.13, duration: 0.2, gain: 0.16, type: 'sine', attack: 0.004, sustain: 0.22, release: 0.1, harmonics: MARIMBA_HARMONICS, reverb: 0.26 },
		],
	},
	recycle: {
		noises: makeRecycleNoises(0.13, 2600),
	},
	menuPopup: makeMenuClick(1200, 0.055),
};

const WIN11_BANK: EraSoundBank = {
	startup: {
		voices: [
			// serene Fluent Fmaj9 rising bloom with rounded kalimba bells and lush stereo hall
			{ freq: N.F3, start: 0.0, duration: 2.0, gain: 0.14, type: 'sine', detune: -4, attack: 0.24, sustain: 0.58, release: 0.9, filterFreq: 900, filterType: 'lowpass', pan: -0.22, reverb: 0.65 },
			{ freq: N.C4, start: 0.05, duration: 1.95, gain: 0.12, type: 'sine', detune: 4, attack: 0.24, sustain: 0.55, release: 0.88, filterFreq: 1050, filterType: 'lowpass', pan: 0.22, reverb: 0.65 },
			{ freq: N.G4, start: 0.08, duration: 0.72, gain: 0.14, type: 'sine', attack: 0.018, decay: 0.25, sustain: 0.32, release: 0.38, harmonics: KALIMBA_HARMONICS, pan: -0.2, reverb: 0.62 },
			{ freq: N.A4, start: 0.3, duration: 0.78, gain: 0.15, type: 'sine', attack: 0.018, decay: 0.26, sustain: 0.34, release: 0.42, harmonics: KALIMBA_HARMONICS, pan: 0.0, reverb: 0.65 },
			{ freq: N.C5, start: 0.52, duration: 0.92, gain: 0.15, type: 'sine', attack: 0.018, decay: 0.3, sustain: 0.36, release: 0.52, harmonics: KALIMBA_HARMONICS, pan: 0.2, reverb: 0.68 },
			{ freq: N.E5, start: 0.78, duration: 1.25, gain: 0.16, type: 'sine', attack: 0.022, decay: 0.36, sustain: 0.38, release: 0.75, harmonics: GLASS_HARMONICS, pan: -0.1, reverb: 0.72 },
			{ freq: N.G5, start: 0.86, duration: 1.18, gain: 0.1, type: 'sine', attack: 0.04, decay: 0.38, sustain: 0.28, release: 0.7, pan: 0.22, reverb: 0.75 },
		],
	},
	shutdown: {
		voices: [
			{ freq: N.E5, start: 0.0, duration: 0.34, gain: 0.14, type: 'sine', attack: 0.015, decay: 0.15, sustain: 0.28, release: 0.16, harmonics: KALIMBA_HARMONICS, pan: 0.12, reverb: 0.55 },
			{ freq: N.C5, start: 0.18, duration: 0.36, gain: 0.14, type: 'sine', attack: 0.015, decay: 0.16, sustain: 0.28, release: 0.18, harmonics: KALIMBA_HARMONICS, pan: -0.1, reverb: 0.56 },
			{ freq: N.A4, start: 0.38, duration: 0.4, gain: 0.15, type: 'sine', attack: 0.015, decay: 0.18, sustain: 0.3, release: 0.2, harmonics: KALIMBA_HARMONICS, pan: 0.08, reverb: 0.58 },
			{ freq: N.F4, start: 0.6, duration: 0.86, gain: 0.16, type: 'sine', attack: 0.02, decay: 0.28, sustain: 0.34, release: 0.5, harmonics: KALIMBA_HARMONICS, reverb: 0.62 },
		],
	},
	exclamation: {
		voices: [
			{ freq: N.A4, start: 0.0, duration: 0.22, gain: 0.15, type: 'sine', attack: 0.01, decay: 0.1, sustain: 0.22, release: 0.1, harmonics: KALIMBA_HARMONICS, filterFreq: 2200, filterType: 'lowpass', reverb: 0.38 },
			{ freq: N.C5, start: 0.09, duration: 0.3, gain: 0.16, type: 'sine', attack: 0.01, decay: 0.14, sustain: 0.24, release: 0.14, harmonics: KALIMBA_HARMONICS, filterFreq: 2400, filterType: 'lowpass', reverb: 0.42 },
		],
	},
	critical: {
		voices: [
			// rounded warm low double-pulse so Fluent errors stay calm rather than harsh
			{ freq: N.F2, start: 0.0, duration: 0.17, gain: 0.21, type: 'sine', attack: 0.008, decay: 0.08, sustain: 0.24, release: 0.08, filterFreq: 420, filterType: 'lowpass', reverb: 0.22 },
			{ freq: N.C3, start: 0.0, duration: 0.17, gain: 0.13, type: 'triangle', attack: 0.008, decay: 0.08, sustain: 0.18, release: 0.08, filterFreq: 540, filterType: 'lowpass', reverb: 0.22 },
			{ freq: N.Eb2, start: 0.14, duration: 0.24, gain: 0.21, type: 'sine', attack: 0.008, decay: 0.1, sustain: 0.24, release: 0.12, filterFreq: 400, filterType: 'lowpass', reverb: 0.24 },
			{ freq: N.Bb2, start: 0.14, duration: 0.24, gain: 0.13, type: 'triangle', attack: 0.008, decay: 0.1, sustain: 0.18, release: 0.12, filterFreq: 500, filterType: 'lowpass', reverb: 0.24 },
		],
	},
	asterisk: {
		voices: [
			{ freq: N.C5, start: 0, duration: 0.26, gain: 0.15, type: 'sine', attack: 0.008, decay: 0.12, sustain: 0.2, release: 0.12, harmonics: KALIMBA_HARMONICS, reverb: 0.38 },
			{ freq: N.G5, start: 0.015, duration: 0.24, gain: 0.09, type: 'sine', attack: 0.008, decay: 0.11, sustain: 0.16, release: 0.12, reverb: 0.42 },
		],
	},
	ding: {
		voices: [
			{ freq: N.A5, start: 0, duration: 0.3, gain: 0.16, type: 'sine', attack: 0.007, decay: 0.14, sustain: 0.16, release: 0.14, harmonics: KALIMBA_HARMONICS, reverb: 0.4 },
		],
	},
	notify: {
		voices: [
			{ freq: N.F5, start: 0.0, duration: 0.18, gain: 0.14, type: 'sine', attack: 0.008, decay: 0.09, sustain: 0.22, release: 0.08, harmonics: KALIMBA_HARMONICS, reverb: 0.4 },
			{ freq: N.A5, start: 0.095, duration: 0.28, gain: 0.15, type: 'sine', attack: 0.008, decay: 0.13, sustain: 0.22, release: 0.14, harmonics: KALIMBA_HARMONICS, reverb: 0.46 },
		],
	},
	deviceConnect: {
		voices: [
			{ freq: N.F4, start: 0.0, duration: 0.13, gain: 0.14, type: 'sine', attack: 0.008, sustain: 0.25, release: 0.06, harmonics: KALIMBA_HARMONICS, reverb: 0.34 },
			{ freq: N.C5, start: 0.09, duration: 0.24, gain: 0.16, type: 'sine', attack: 0.008, sustain: 0.26, release: 0.12, harmonics: KALIMBA_HARMONICS, reverb: 0.4 },
		],
	},
	deviceDisconnect: {
		voices: [
			{ freq: N.C5, start: 0.0, duration: 0.13, gain: 0.14, type: 'sine', attack: 0.008, sustain: 0.25, release: 0.06, harmonics: KALIMBA_HARMONICS, reverb: 0.34 },
			{ freq: N.F4, start: 0.09, duration: 0.24, gain: 0.16, type: 'sine', attack: 0.008, sustain: 0.26, release: 0.12, harmonics: KALIMBA_HARMONICS, reverb: 0.4 },
		],
	},
	recycle: {
		noises: makeRecycleNoises(0.11, 2900),
	},
	menuPopup: makeMenuClick(1420, 0.048),
};

const SOUND_BANKS: Readonly<Record<WinAudioEditionId, EraSoundBank>> = {
	win95: WIN95_BANK,
	win98: WIN98_BANK,
	win2k: WIN2K_BANK,
	winxp: WINXP_BANK,
	win7: WIN7_BANK,
	win10: WIN10_BANK,
	win11: WIN11_BANK,
};

function createReverbImpulse(ctx: AudioContext): AudioBuffer {
	const sampleRate = ctx.sampleRate;
	const length = Math.max(1, Math.floor(sampleRate * REVERB_DURATION_SEC));
	const impulse = ctx.createBuffer(2, length, sampleRate);
	// deterministic LCG so impulse response is reproducible and never depends on external assets
	let seed = 0x51a7c3d9;
	const nextRandom = (): number => {
		seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
		return (seed / 0xffffffff) * 2 - 1;
	};
	for (let ch = 0; ch < 2; ch += 1) {
		const channel = impulse.getChannelData(ch);
		for (let i = 0; i < length; i += 1) {
			const t = i / length;
			const decay = Math.pow(1 - t, 2.8);
			channel[i] = nextRandom() * decay * 0.45;
		}
	}
	return impulse;
}

function createNoiseBuffer(ctx: AudioContext): AudioBuffer {
	const sampleRate = ctx.sampleRate;
	const length = Math.max(1, Math.floor(sampleRate * NOISE_DURATION_SEC));
	const buffer = ctx.createBuffer(1, length, sampleRate);
	const data = buffer.getChannelData(0);
	let seed = 0x2f6e2b1d;
	for (let i = 0; i < length; i += 1) {
		seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
		data[i] = (seed / 0xffffffff) * 2 - 1;
	}
	return buffer;
}

export class WinSystemAudio {
	private ctx: AudioContext | null = null;
	private masterGain: GainNode | null = null;
	private compressor: DynamicsCompressorNode | null = null;
	private reverbNode: ConvolverNode | null = null;
	private noiseBuffer: AudioBuffer | null = null;
	private volume: number;
	private muted: boolean;
	private unavailable = false;

	constructor(options?: WinSystemAudioOptions) {
		this.volume = clampVolume(options?.volume ?? 75);
		this.muted = Boolean(options?.muted ?? false);
	}

	getVolume(): number {
		return this.volume;
	}

	setVolume(volume: number): void {
		this.volume = clampVolume(volume);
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
		const ctx = this.ensureContext();
		if (ctx == null) return false;
		if (ctx.state === 'suspended') {
			ctx.resume().catch(() => {
				// autoplay policies may still block until the next user gesture
			});
		}
		return true;
	}

	play(editionId: WinAudioEditionId | string, event: WinSoundEvent): boolean {
		if (this.muted || this.volume <= 0) return false;
		const ctx = this.ensureContext();
		if (ctx == null || this.masterGain == null) return false;

		if (ctx.state === 'suspended') {
			ctx.resume().catch(() => {
				// ignore autoplay rejection so callers never see unhandled rejections
			});
		}

		const era = normalizeWinAudioEdition(editionId);
		const bank = SOUND_BANKS[era];
		const patch = bank[event];
		if (patch == null) return false;

		const now = ctx.currentTime + 0.008;
		if (patch.voices != null) {
			for (let i = 0; i < patch.voices.length; i += 1) {
				this.scheduleVoice(ctx, now, patch.voices[i]);
			}
		}
		if (patch.noises != null) {
			for (let i = 0; i < patch.noises.length; i += 1) {
				this.scheduleNoise(ctx, now, patch.noises[i]);
			}
		}
		return true;
	}

	dispose(): void {
		if (this.ctx == null) return;
		const ctx = this.ctx;
		this.ctx = null;
		this.masterGain = null;
		this.compressor = null;
		this.reverbNode = null;
		this.noiseBuffer = null;
		ctx.close().catch(() => {
			// ignore close errors on already-closed contexts
		});
	}

	private ensureContext(): AudioContext | null {
		if (this.ctx != null) return this.ctx;
		if (this.unavailable) return null;

		const Ctor = resolveAudioContextCtor();
		if (Ctor == null) {
			this.unavailable = true;
			return null;
		}

		try {
			const ctx = new Ctor();
			const masterGain = ctx.createGain();
			const compressor = ctx.createDynamicsCompressor();
			compressor.threshold.value = -10;
			compressor.knee.value = 18;
			compressor.ratio.value = 4;
			compressor.attack.value = 0.004;
			compressor.release.value = 0.12;

			masterGain.gain.value = this.computeLinearGain();
			masterGain.connect(compressor);
			compressor.connect(ctx.destination);

			let reverbNode: ConvolverNode | null = null;
			if (typeof ctx.createConvolver === 'function') {
				reverbNode = ctx.createConvolver();
				reverbNode.buffer = createReverbImpulse(ctx);
				reverbNode.connect(masterGain);
			}

			this.ctx = ctx;
			this.masterGain = masterGain;
			this.compressor = compressor;
			this.reverbNode = reverbNode;
			this.noiseBuffer = createNoiseBuffer(ctx);
			return ctx;
		} catch {
			// headless runtimes or strict browser policies can throw on AudioContext construction
			this.unavailable = true;
			return null;
		}
	}

	private computeLinearGain(): number {
		if (this.muted || this.volume <= 0) return 0;
		// perceptual curve so 50% feels natural rather than overly loud
		const normalized = this.volume / 100;
		return normalized * normalized;
	}

	private syncMasterGain(): void {
		if (this.ctx == null || this.masterGain == null) return;
		const target = this.computeLinearGain();
		const now = this.ctx.currentTime;
		this.masterGain.gain.cancelScheduledValues(now);
		this.masterGain.gain.setTargetAtTime(target, now, 0.015);
	}

	private routeToOutput(
		ctx: AudioContext,
		source: AudioNode,
		pan: number | undefined,
		reverbAmount: number | undefined
	): AudioNode[] {
		const created: AudioNode[] = [];
		let tail: AudioNode = source;

		if (pan != null && pan !== 0 && typeof ctx.createStereoPanner === 'function') {
			const panner = ctx.createStereoPanner();
			panner.pan.value = Math.max(-1, Math.min(1, pan));
			tail.connect(panner);
			tail = panner;
			created.push(panner);
		}

		if (this.masterGain != null) {
			tail.connect(this.masterGain);
		}

		if (reverbAmount != null && reverbAmount > 0 && this.reverbNode != null) {
			const wetGain = ctx.createGain();
			wetGain.gain.value = Math.min(1, reverbAmount);
			tail.connect(wetGain);
			wetGain.connect(this.reverbNode);
			created.push(wetGain);
		}

		return created;
	}

	private scheduleVoice(ctx: AudioContext, baseTime: number, spec: VoiceSpec): void {
		const start = baseTime + spec.start;
		const duration = Math.max(0.015, spec.duration);
		const end = start + duration;

		const attack = Math.min(spec.attack ?? 0.01, duration * 0.45);
		const release = Math.min(spec.release ?? duration * 0.45, duration - attack);
		const decay = Math.min(spec.decay ?? duration * 0.25, Math.max(0.005, duration - attack - release));
		const sustainRatio = Math.max(0.05, Math.min(1, spec.sustain ?? 0.35));
		const peak = Math.max(MIN_GAIN, spec.gain);
		const sustainLevel = Math.max(MIN_GAIN, peak * sustainRatio);

		const env = ctx.createGain();
		env.gain.setValueAtTime(MIN_GAIN, start);
		env.gain.linearRampToValueAtTime(peak, start + attack);
		env.gain.exponentialRampToValueAtTime(sustainLevel, start + attack + decay);
		const releaseStart = Math.max(start + attack + decay, end - release);
		env.gain.setValueAtTime(sustainLevel, releaseStart);
		env.gain.exponentialRampToValueAtTime(MIN_GAIN, end);
		env.gain.linearRampToValueAtTime(0, end + 0.008);

		const cleanupNodes: AudioNode[] = [env];
		let busInput: AudioNode = env;

		if (spec.filterFreq != null) {
			const filter = ctx.createBiquadFilter();
			filter.type = spec.filterType ?? 'lowpass';
			filter.frequency.setValueAtTime(spec.filterFreq, start);
			if (spec.filterEnd != null) {
				filter.frequency.exponentialRampToValueAtTime(Math.max(40, spec.filterEnd), end);
			}
			if (spec.filterQ != null) {
				filter.Q.value = spec.filterQ;
			}
			filter.connect(env);
			busInput = filter;
			cleanupNodes.push(filter);
		}

		const routed = this.routeToOutput(ctx, env, spec.pan, spec.reverb);
		for (let i = 0; i < routed.length; i += 1) {
			cleanupNodes.push(routed[i]);
		}

		const osc = ctx.createOscillator();
		osc.type = spec.type;
		osc.frequency.setValueAtTime(spec.freq, start);
		if (spec.freqEnd != null) {
			osc.frequency.exponentialRampToValueAtTime(Math.max(20, spec.freqEnd), end);
		}
		if (spec.detune != null) {
			osc.detune.setValueAtTime(spec.detune, start);
		}
		osc.connect(busInput);
		osc.start(start);
		osc.stop(end + 0.015);

		if (spec.harmonics != null) {
			for (let i = 0; i < spec.harmonics.length; i += 1) {
				const partial = spec.harmonics[i];
				const pFreq = spec.freq * partial.ratio;
				if (pFreq > ctx.sampleRate * 0.45) continue;

				const pDur = Math.max(0.015, duration * (partial.decayRatio ?? 0.6));
				const pEnd = start + pDur;
				const pGain = ctx.createGain();
				pGain.gain.setValueAtTime(MIN_GAIN, start);
				pGain.gain.linearRampToValueAtTime(Math.max(MIN_GAIN, partial.gain), start + Math.min(attack, pDur * 0.3));
				pGain.gain.exponentialRampToValueAtTime(MIN_GAIN, pEnd);

				const pOsc = ctx.createOscillator();
				pOsc.type = partial.type ?? 'sine';
				pOsc.frequency.setValueAtTime(pFreq, start);
				if (spec.detune != null) {
					pOsc.detune.setValueAtTime(spec.detune, start);
				}
				pOsc.connect(pGain);
				pGain.connect(busInput);
				pOsc.start(start);
				pOsc.stop(pEnd + 0.01);
				pOsc.onended = () => {
					pOsc.disconnect();
					pGain.disconnect();
				};
			}
		}

		osc.onended = () => {
			osc.disconnect();
			for (let i = 0; i < cleanupNodes.length; i += 1) {
				cleanupNodes[i].disconnect();
			}
		};
	}

	private scheduleNoise(ctx: AudioContext, baseTime: number, spec: NoiseSpec): void {
		if (this.noiseBuffer == null) return;
		const start = baseTime + spec.start;
		const duration = Math.max(0.01, spec.duration);
		const end = start + duration;
		const attack = Math.min(spec.attack ?? 0.004, duration * 0.4);

		const source = ctx.createBufferSource();
		source.buffer = this.noiseBuffer;

		const filter = ctx.createBiquadFilter();
		filter.type = spec.filterType;
		filter.frequency.setValueAtTime(spec.filterFreq, start);
		if (spec.filterQ != null) {
			filter.Q.value = spec.filterQ;
		}

		const env = ctx.createGain();
		env.gain.setValueAtTime(MIN_GAIN, start);
		env.gain.linearRampToValueAtTime(Math.max(MIN_GAIN, spec.gain), start + attack);
		env.gain.exponentialRampToValueAtTime(MIN_GAIN, end);
		env.gain.linearRampToValueAtTime(0, end + 0.006);

		source.connect(filter);
		filter.connect(env);

		const routed = this.routeToOutput(ctx, env, spec.pan, spec.reverb);
		source.start(start);
		source.stop(end + 0.01);
		source.onended = () => {
			source.disconnect();
			filter.disconnect();
			env.disconnect();
			for (let i = 0; i < routed.length; i += 1) {
				routed[i].disconnect();
			}
		};
	}
}

export const winSystemAudio = new WinSystemAudio();
