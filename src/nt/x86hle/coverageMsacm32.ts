// msacm32.dll: the audio compression manager with its built-in drivers.
//
// Four drivers are installed, the ones an XP machine ships: the internal PCM
// converter (bit depth 8/16, mono/stereo, any sample rate by linear interpolation),
// the Microsoft IMA ADPCM codec (imaadp32.acm, decode and encode), the Microsoft
// ADPCM codec (msadp32.acm, decode) and the CCITT G.711 A-law and u-law codec
// (msg711.acm). Streams convert synchronously; a stream opened with
// ACM_STREAMOPENF_ASYNC gets its MM_ACM_OPEN, MM_ACM_DONE and MM_ACM_CLOSE
// notifications through the callback it named, as the ACM does for a driver
// without asynchronous support of its own.
//
// acmFormatChoose has no dialog to show. Like ChooseColor and ChooseFont without
// a host dialog, it accepts what the dialog would open with: the caller's format
// (ACMFORMATCHOOSE_STYLEF_INITTOWFXSTRUCT) or the first format that meets the
// enumeration restrictions.

import { CoverageCall, def } from './apiCoverageCore';

const ACM = 'msacm32.dll';

const MMSYSERR_NOERROR = 0;
const MMSYSERR_INVALHANDLE = 5;
const MMSYSERR_NOTSUPPORTED = 8;
const MMSYSERR_INVALFLAG = 10;
const MMSYSERR_INVALPARAM = 11;
const ACMERR_NOTPOSSIBLE = 512;
const ACMERR_BUSY = 513;
const ACMERR_UNPREPARED = 514;

const WAVE_FORMAT_PCM = 1;
const WAVE_FORMAT_ADPCM = 2;
const WAVE_FORMAT_ALAW = 6;
const WAVE_FORMAT_MULAW = 7;
const WAVE_FORMAT_IMA_ADPCM = 0x11;

const SUPPORTF_CODEC = 1;
const SUPPORTF_CONVERTER = 2;

const MM_ACM_OPEN = 0x3d4;
const MM_ACM_CLOSE = 0x3d5;
const MM_ACM_DONE = 0x3d6;

const STATUSF_DONE = 0x0001_0000;
const STATUSF_PREPARED = 0x0002_0000;
const STATUSF_INQUEUE = 0x0010_0000;

// ---------------------------------------------------------------------------
// formats

interface Wfx {
	tag: number;
	channels: number;
	rate: number;
	avgBytes: number;
	blockAlign: number;
	bits: number;
	// samples per block (ADPCM) and MS ADPCM coefficient pairs
	spb: number;
	coefs: Array<[number, number]>;
}

const MSADPCM_COEFS: Array<[number, number]> = [
	[256, 0],
	[512, -256],
	[0, 0],
	[192, 64],
	[240, 0],
	[460, -208],
	[392, -232],
];

// reads a WAVEFORMATEX (a 16-byte PCMWAVEFORMAT for PCM has no cbSize)
const readWfx = (c: CoverageCall, p: number): Wfx => {
	const m = c.mem;
	const w: Wfx = {
		tag: m.readU16(p),
		channels: m.readU16(p + 2),
		rate: m.readU32(p + 4),
		avgBytes: m.readU32(p + 8),
		blockAlign: m.readU16(p + 12),
		bits: m.readU16(p + 14),
		spb: 0,
		coefs: [],
	};
	if (w.tag === WAVE_FORMAT_IMA_ADPCM && m.readU16(p + 16) >= 2) w.spb = m.readU16(p + 18);
	if (w.tag === WAVE_FORMAT_ADPCM && m.readU16(p + 16) >= 4) {
		w.spb = m.readU16(p + 18);
		const n = Math.min(m.readU16(p + 20), 32);
		for (let i = 0; i < n; i++) w.coefs.push([m.readI16(p + 22 + i * 4), m.readI16(p + 24 + i * 4)]);
	}
	return w;
};

const wfxSize = (w: Wfx): number =>
	w.tag === WAVE_FORMAT_IMA_ADPCM ? 20 : w.tag === WAVE_FORMAT_ADPCM ? 22 + w.coefs.length * 4 : w.tag === WAVE_FORMAT_PCM ? 16 : 18;

const writeWfx = (c: CoverageCall, p: number, w: Wfx, room: number): void => {
	const m = c.mem;
	m.writeU16(p, w.tag);
	m.writeU16(p + 2, w.channels);
	m.writeU32(p + 4, w.rate);
	m.writeU32(p + 8, w.avgBytes);
	m.writeU16(p + 12, w.blockAlign);
	m.writeU16(p + 14, w.bits);
	if (room < 18) return;
	if (w.tag === WAVE_FORMAT_IMA_ADPCM) {
		m.writeU16(p + 16, 2);
		m.writeU16(p + 18, w.spb);
	} else if (w.tag === WAVE_FORMAT_ADPCM) {
		m.writeU16(p + 16, 4 + w.coefs.length * 4);
		m.writeU16(p + 18, w.spb);
		m.writeU16(p + 20, w.coefs.length);
		w.coefs.forEach(([a, b], i) => {
			m.writeU16(p + 22 + i * 4, a & 0xffff);
			m.writeU16(p + 24 + i * 4, b & 0xffff);
		});
	} else m.writeU16(p + 16, 0);
};

const pcm = (rate: number, bits: number, channels: number): Wfx => ({
	tag: WAVE_FORMAT_PCM,
	channels,
	rate,
	bits,
	blockAlign: (channels * bits) / 8,
	avgBytes: (rate * channels * bits) / 8,
	spb: 0,
	coefs: [],
});

// the codecs' block size: 256 bytes per channel up to 11 kHz, doubling with the rate
const adpcmBlock = (rate: number, channels: number): number => 256 * channels * Math.max(1, Math.floor(rate / 11025));
const imaSpb = (block: number, ch: number): number => ((block - 4 * ch) * 8) / (4 * ch) + 1;
const msSpb = (block: number, ch: number): number => ((block - 7 * ch) * 8) / (4 * ch) + 2;

const ima = (rate: number, channels: number): Wfx => {
	const blockAlign = adpcmBlock(rate, channels);
	const spb = imaSpb(blockAlign, channels);
	return { tag: WAVE_FORMAT_IMA_ADPCM, channels, rate, bits: 4, blockAlign, spb, avgBytes: Math.floor((rate * blockAlign) / spb), coefs: [] };
};
const msadpcm = (rate: number, channels: number): Wfx => {
	const blockAlign = adpcmBlock(rate, channels);
	const spb = msSpb(blockAlign, channels);
	return {
		tag: WAVE_FORMAT_ADPCM,
		channels,
		rate,
		bits: 4,
		blockAlign,
		spb,
		avgBytes: Math.floor((rate * blockAlign) / spb),
		coefs: MSADPCM_COEFS.map(([a, b]) => [a, b] as [number, number]),
	};
};
const g711 = (tag: number, rate: number, channels: number): Wfx => ({
	tag,
	channels,
	rate,
	bits: 8,
	blockAlign: channels,
	avgBytes: rate * channels,
	spb: 0,
	coefs: [],
});

const validPcm = (w: Wfx): boolean =>
	w.tag === WAVE_FORMAT_PCM && (w.channels === 1 || w.channels === 2) && (w.bits === 8 || w.bits === 16) && w.rate > 0 && w.blockAlign === (w.channels * w.bits) / 8;
const validIma = (w: Wfx): boolean =>
	w.tag === WAVE_FORMAT_IMA_ADPCM &&
	(w.channels === 1 || w.channels === 2) &&
	w.bits === 4 &&
	w.rate > 0 &&
	w.blockAlign > 4 * w.channels &&
	w.blockAlign % (4 * w.channels) === 0 &&
	w.spb === imaSpb(w.blockAlign, w.channels);
const validMs = (w: Wfx): boolean =>
	w.tag === WAVE_FORMAT_ADPCM &&
	(w.channels === 1 || w.channels === 2) &&
	w.bits === 4 &&
	w.rate > 0 &&
	w.blockAlign > 7 * w.channels &&
	w.spb === msSpb(w.blockAlign, w.channels) &&
	w.coefs.length >= 7 &&
	MSADPCM_COEFS.every(([a, b], i) => w.coefs[i][0] === a && w.coefs[i][1] === b);
const validG711 = (w: Wfx): boolean =>
	(w.tag === WAVE_FORMAT_ALAW || w.tag === WAVE_FORMAT_MULAW) && (w.channels === 1 || w.channels === 2) && w.bits === 8 && w.rate > 0 && w.blockAlign === w.channels;

const STD_RATES = [8000, 11025, 22050, 44100];

interface Driver {
	short: string;
	long: string;
	features: string;
	pid: number;
	support: number;
	tags: Array<{ tag: number; name: string; formats: () => Wfx[]; valid: (w: Wfx) => boolean }>;
}

const PCM_TAG = {
	tag: WAVE_FORMAT_PCM,
	name: 'PCM',
	formats: (): Wfx[] => [...STD_RATES, 48000].flatMap((r) => [8, 16].flatMap((b) => [1, 2].map((ch) => pcm(r, b, ch)))),
	valid: validPcm,
};

const DRIVERS: Driver[] = [
	{
		short: 'MS-PCM',
		long: 'Microsoft PCM Converter',
		features: 'Converts between PCM formats.',
		pid: 38,
		support: SUPPORTF_CONVERTER,
		tags: [PCM_TAG],
	},
	{
		short: 'Microsoft IMA ADPCM',
		long: 'Microsoft IMA ADPCM CODEC',
		features: 'Compresses and decompresses IMA ADPCM audio data.',
		pid: 34,
		support: SUPPORTF_CODEC,
		tags: [
			PCM_TAG,
			{ tag: WAVE_FORMAT_IMA_ADPCM, name: 'IMA ADPCM', formats: () => STD_RATES.flatMap((r) => [1, 2].map((ch) => ima(r, ch))), valid: validIma },
		],
	},
	{
		short: 'Microsoft ADPCM',
		long: 'Microsoft ADPCM CODEC',
		features: 'Decompresses Microsoft ADPCM audio data.',
		pid: 33,
		support: SUPPORTF_CODEC,
		tags: [
			PCM_TAG,
			{ tag: WAVE_FORMAT_ADPCM, name: 'Microsoft ADPCM', formats: () => STD_RATES.flatMap((r) => [1, 2].map((ch) => msadpcm(r, ch))), valid: validMs },
		],
	},
	{
		short: 'Microsoft CCITT G.711',
		long: 'Microsoft CCITT G.711 A-Law and u-Law CODEC',
		features: 'Compresses and decompresses CCITT G.711 A-Law and u-Law audio data.',
		pid: 37,
		support: SUPPORTF_CODEC,
		tags: [
			PCM_TAG,
			{
				tag: WAVE_FORMAT_ALAW,
				name: 'CCITT A-Law',
				formats: () => STD_RATES.flatMap((r) => [1, 2].map((ch) => g711(WAVE_FORMAT_ALAW, r, ch))),
				valid: validG711,
			},
			{
				tag: WAVE_FORMAT_MULAW,
				name: 'CCITT u-Law',
				formats: () => STD_RATES.flatMap((r) => [1, 2].map((ch) => g711(WAVE_FORMAT_MULAW, r, ch))),
				valid: validG711,
			},
		],
	},
];

const HADID_BASE = 0x00ac_d010;
const hadidOf = (i: number): number => HADID_BASE + i * 0x10;
const driverOfId = (h: number): number => {
	const i = (h - HADID_BASE) / 0x10;
	return Number.isInteger(i) && i >= 0 && i < DRIVERS.length ? i : -1;
};

// opened drivers and streams
const openDrivers = new Map<number, number>();
let nextHad = 0x00ac_e004;

// a driver index from an HACMDRIVERID or an opened HACMDRIVER, -1 if neither
const driverOf = (h: number): number => {
	const d = driverOfId(h);
	if (d >= 0) return d;
	return openDrivers.get(h) ?? -1;
};

// which driver turns src into dst, -1 when none does
function converter(src: Wfx, dst: Wfx): number {
	if (validPcm(src) && validPcm(dst)) return 0;
	const same = src.rate === dst.rate && src.channels === dst.channels;
	if (validIma(src) && validPcm(dst) && same) return 1;
	if (validPcm(src) && validIma(dst) && same) return 1;
	if (validMs(src) && validPcm(dst) && same) return 2;
	if (validG711(src) && validPcm(dst) && dst.bits === 16 && same) return 3;
	if (validPcm(src) && src.bits === 16 && validG711(dst) && same) return 3;
	return -1;
}

const tagName = (tag: number): string => DRIVERS.flatMap((d) => d.tags).find((t) => t.tag === tag)?.name ?? '';

// "44.100 kHz, 16 Bit, Stereo"
const formatText = (w: Wfx): string =>
	`${Math.floor(w.rate / 1000)}.${String(w.rate % 1000).padStart(3, '0')} kHz, ${w.bits} Bit, ${w.channels === 1 ? 'Mono' : w.channels === 2 ? 'Stereo' : `${w.channels} Channels`}`;

const knownFormat = (w: Wfx): { driver: number; support: number } | null => {
	for (let i = 0; i < DRIVERS.length; i++) {
		if (DRIVERS[i].tags.some((t) => t.tag === w.tag && t.valid(w))) return { driver: i, support: DRIVERS[i].support };
	}
	return null;
};

// ---------------------------------------------------------------------------
// drivers

def(ACM, 'acmDriverEnum', 3, async (c) => {
	const [fn, inst] = [c.arg(0), c.arg(1)];
	if (fn === 0) return c.ret(MMSYSERR_INVALPARAM);
	if (c.arg(2) & ~0xc000_0000) return c.ret(MMSYSERR_INVALFLAG);
	for (let i = 0; i < DRIVERS.length; i++) {
		if (!(await c.callGuest(fn, [hadidOf(i), inst, DRIVERS[i].support]))) break;
	}
	c.ret(MMSYSERR_NOERROR);
});

def(ACM, 'acmDriverID', 3, (c) => {
	const [hao, out] = [c.arg(0), c.arg(1)];
	if (out === 0) return c.ret(MMSYSERR_INVALPARAM);
	if (c.arg(2) !== 0) return c.ret(MMSYSERR_INVALFLAG);
	const s = streams.get(hao);
	const d = s ? s.driver : driverOf(hao);
	if (d < 0) return c.ret(MMSYSERR_INVALHANDLE);
	c.mem.writeU32(out, hadidOf(d));
	c.ret(MMSYSERR_NOERROR);
});

def(ACM, 'acmDriverOpen', 3, (c) => {
	const [phad, hadid] = [c.arg(0), c.arg(1)];
	if (phad === 0) return c.ret(MMSYSERR_INVALPARAM);
	if (c.arg(2) !== 0) return c.ret(MMSYSERR_INVALFLAG);
	const d = driverOfId(hadid);
	if (d < 0) return c.ret(MMSYSERR_INVALHANDLE);
	const had = nextHad;
	nextHad += 4;
	openDrivers.set(had, d);
	c.mem.writeU32(phad, had);
	c.ret(MMSYSERR_NOERROR);
});

def(ACM, 'acmDriverClose', 2, (c) => {
	const had = c.arg(0);
	if (c.arg(1) !== 0) return c.ret(MMSYSERR_INVALFLAG);
	if (!openDrivers.has(had)) return c.ret(MMSYSERR_INVALHANDLE);
	if ([...streams.values()].some((s) => s.had === had)) return c.ret(ACMERR_BUSY);
	openDrivers.delete(had);
	c.ret(MMSYSERR_NOERROR);
});

// ACMDRIVERDETAILS: cbStruct, fccType, fccComp, wMid, wPid, vdwACM, vdwDriver, fdwSupport,
// cFormatTags, cFilterTags, hicon, then szShortName[32], szLongName[128], szCopyright[80],
// szLicensing[128], szFeatures[512]; the caller's cbStruct says how much it takes
def(ACM, ['acmDriverDetailsA', 'acmDriverDetailsW'], 3, (c) => {
	const [hadid, p] = [c.arg(0), c.arg(1)];
	if (c.arg(2) !== 0) return c.ret(MMSYSERR_INVALFLAG);
	const d = driverOf(hadid);
	if (d < 0) return c.ret(MMSYSERR_INVALHANDLE);
	if (p === 0) return c.ret(MMSYSERR_INVALPARAM);
	const want = c.mem.readU32(p);
	if (want < 4) return c.ret(MMSYSERR_INVALPARAM);
	const u = c.wide ? 2 : 1;
	const size = 40 + (32 + 128 + 80 + 128 + 512) * u;
	const tmp = c.scratch(size);
	const drv = DRIVERS[d];
	const m = c.mem;
	m.writeU32(tmp, Math.min(want, size));
	m.writeU32(tmp + 4, 0x63647561); // 'audc'
	m.writeU32(tmp + 8, 0);
	m.writeU16(tmp + 12, 1); // MM_MICROSOFT
	m.writeU16(tmp + 14, drv.pid);
	m.writeU32(tmp + 16, 0x0500_0000);
	m.writeU32(tmp + 20, 0x0500_0000);
	m.writeU32(tmp + 24, drv.support);
	m.writeU32(tmp + 28, drv.tags.length);
	m.writeU32(tmp + 32, 0);
	m.writeU32(tmp + 36, 0);
	let o = tmp + 40;
	for (const [s, n] of [
		[drv.short, 32],
		[drv.long, 128],
		['Copyright (C) 1992-2001 Microsoft Corporation', 80],
		['', 128],
		[drv.features, 512],
	] as const) {
		c.putStr(o, s, n);
		o += n * u;
	}
	m.writeBytes(p, m.readBytes(tmp, Math.min(want, size)));
	m.heapFree(tmp);
	c.ret(MMSYSERR_NOERROR);
});

// ACM_METRIC_* answers for the four installed drivers (no local, disabled or hardware ones)
def(ACM, 'acmMetrics', 3, (c) => {
	const [hao, metric, p] = [c.arg(0), c.arg(1), c.arg(2)];
	if (p === 0) return c.ret(MMSYSERR_INVALPARAM);
	const d = hao !== 0 ? (streams.get(hao)?.driver ?? driverOf(hao)) : -1;
	if (hao !== 0 && d < 0) return c.ret(MMSYSERR_INVALHANDLE);
	const maxFormat = (drvs: Driver[]): number => Math.max(...drvs.flatMap((dr) => dr.tags.flatMap((t) => t.formats().map(wfxSize18))));
	let v: number;
	switch (metric) {
		case 1: // COUNT_DRIVERS
			v = DRIVERS.length;
			break;
		case 2: // COUNT_CODECS
			v = DRIVERS.filter((x) => x.support & SUPPORTF_CODEC).length;
			break;
		case 3: // COUNT_CONVERTERS
			v = DRIVERS.filter((x) => x.support & SUPPORTF_CONVERTER).length;
			break;
		case 4: // COUNT_FILTERS
		case 5: // COUNT_DISABLED
		case 6: // COUNT_HARDWARE
		case 20: // COUNT_LOCAL_DRIVERS
		case 21:
		case 22:
		case 23:
		case 24:
		case 51: // MAX_SIZE_FILTER
			v = 0;
			break;
		case 50: // MAX_SIZE_FORMAT
			v = maxFormat(d >= 0 ? [DRIVERS[d]] : DRIVERS);
			break;
		case 100: // DRIVER_SUPPORT
			if (d < 0) return c.ret(MMSYSERR_INVALHANDLE);
			v = DRIVERS[d].support;
			break;
		case 101: // DRIVER_PRIORITY
			if (d < 0) return c.ret(MMSYSERR_INVALHANDLE);
			v = d + 1;
			break;
		default:
			return c.ret(MMSYSERR_NOTSUPPORTED);
	}
	c.mem.writeU32(p, v);
	c.ret(MMSYSERR_NOERROR);
});

// formats are passed around as WAVEFORMATEX, so even PCM counts its cbSize word
const wfxSize18 = (w: Wfx): number => Math.max(18, wfxSize(w));

// ---------------------------------------------------------------------------
// format tags and formats

// the format tags a driver handle (or every driver, PCM once) offers
const tagsFor = (d: number): Array<{ driver: number; t: Driver['tags'][number] }> => {
	if (d >= 0) return DRIVERS[d].tags.map((t) => ({ driver: d, t }));
	const seen = new Set<number>();
	const out: Array<{ driver: number; t: Driver['tags'][number] }> = [];
	DRIVERS.forEach((drv, i) =>
		drv.tags.forEach((t) => {
			if (seen.has(t.tag)) return;
			seen.add(t.tag);
			out.push({ driver: i, t });
		})
	);
	return out;
};

// ACMFORMATTAGDETAILS: cbStruct, dwFormatTagIndex, dwFormatTag, cbFormatSize, fdwSupport,
// cStandardFormats, szFormatTag[48]
const writeTagDetails = (c: CoverageCall, p: number, index: number, driver: number, t: Driver['tags'][number]): void => {
	const want = c.mem.readU32(p);
	const size = 24 + 48 * (c.wide ? 2 : 1);
	const tmp = c.scratch(size);
	c.mem.writeU32(tmp, Math.min(want, size));
	c.mem.writeU32(tmp + 4, index);
	c.mem.writeU32(tmp + 8, t.tag);
	c.mem.writeU32(tmp + 12, Math.max(...t.formats().map(wfxSize18)));
	c.mem.writeU32(tmp + 16, DRIVERS[driver].support);
	c.mem.writeU32(tmp + 20, t.formats().length);
	c.putStr(tmp + 24, t.name, 48);
	c.mem.writeBytes(p, c.mem.readBytes(tmp, Math.min(want, size)));
	c.mem.heapFree(tmp);
};

def(ACM, ['acmFormatTagDetailsA', 'acmFormatTagDetailsW'], 3, (c) => {
	const [had, p, flags] = [c.arg(0), c.arg(1), c.arg(2)];
	const d = had !== 0 ? driverOf(had) : -1;
	if (had !== 0 && d < 0) return c.ret(MMSYSERR_INVALHANDLE);
	if (p === 0 || c.mem.readU32(p) < 4) return c.ret(MMSYSERR_INVALPARAM);
	const list = tagsFor(d);
	const query = flags & 0xf;
	if (flags & ~0xf) return c.ret(MMSYSERR_INVALFLAG);
	if (query === 0) {
		// ACM_FORMATTAGDETAILSF_INDEX needs a driver
		if (had === 0) return c.ret(MMSYSERR_INVALHANDLE);
		const i = c.mem.readU32(p + 4);
		if (i >= list.length) return c.ret(ACMERR_NOTPOSSIBLE);
		writeTagDetails(c, p, i, list[i].driver, list[i].t);
		return c.ret(MMSYSERR_NOERROR);
	}
	if (query === 1 || query === 2) {
		const tag = c.mem.readU32(p + 8);
		let pick = -1;
		if (query === 1) pick = list.findIndex((x) => x.t.tag === tag);
		else {
			// LARGESTSIZE: the given tag, or the largest of all for WAVE_FORMAT_UNKNOWN
			let best = -1;
			list.forEach((x, i) => {
				if (tag !== 0 && x.t.tag !== tag) return;
				const s = Math.max(...x.t.formats().map(wfxSize18));
				if (s > best) {
					best = s;
					pick = i;
				}
			});
		}
		if (pick < 0) return c.ret(ACMERR_NOTPOSSIBLE);
		writeTagDetails(c, p, pick, list[pick].driver, list[pick].t);
		return c.ret(MMSYSERR_NOERROR);
	}
	c.ret(MMSYSERR_INVALFLAG);
});

// ACMFORMATTAGENUMCB(HACMDRIVERID, LPACMFORMATTAGDETAILS, DWORD_PTR dwInstance, DWORD fdwSupport)
def(ACM, ['acmFormatTagEnumA', 'acmFormatTagEnumW'], 5, async (c) => {
	const [had, p, fn, inst, flags] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	const d = had !== 0 ? driverOf(had) : -1;
	if (had !== 0 && d < 0) return c.ret(MMSYSERR_INVALHANDLE);
	if (p === 0 || fn === 0 || c.mem.readU32(p) < 4) return c.ret(MMSYSERR_INVALPARAM);
	if (flags !== 0) return c.ret(MMSYSERR_INVALFLAG);
	const list = tagsFor(d);
	for (let i = 0; i < list.length; i++) {
		writeTagDetails(c, p, i, list[i].driver, list[i].t);
		if (!(await c.callGuest(fn, [hadidOf(list[i].driver), p, inst, DRIVERS[list[i].driver].support]))) break;
	}
	c.ret(MMSYSERR_NOERROR);
});

// ACMFORMATDETAILS: cbStruct, dwFormatIndex, dwFormatTag, fdwSupport, pwfx, cbwfx, szFormat[128]
const writeFormatDetails = (c: CoverageCall, p: number, index: number, w: Wfx, support: number): void => {
	const want = c.mem.readU32(p);
	c.mem.writeU32(p + 4, index);
	c.mem.writeU32(p + 8, w.tag);
	c.mem.writeU32(p + 12, support);
	if (want >= 24 + 128 * (c.wide ? 2 : 1)) c.putStr(p + 24, formatText(w), 128);
};

def(ACM, ['acmFormatDetailsA', 'acmFormatDetailsW'], 3, (c) => {
	const [had, p, flags] = [c.arg(0), c.arg(1), c.arg(2)];
	const d = had !== 0 ? driverOf(had) : -1;
	if (had !== 0 && d < 0) return c.ret(MMSYSERR_INVALHANDLE);
	if (p === 0 || c.mem.readU32(p) < 24) return c.ret(MMSYSERR_INVALPARAM);
	const [pwfx, cbwfx] = [c.mem.readU32(p + 16), c.mem.readU32(p + 20)];
	if (pwfx === 0) return c.ret(MMSYSERR_INVALPARAM);
	if (flags === 0) {
		// ACM_FORMATDETAILSF_INDEX: dwFormatTag and dwFormatIndex pick one standard format
		const tag = c.mem.readU32(p + 8);
		const entry = tagsFor(d).find((x) => x.t.tag === tag);
		const w = entry?.t.formats()[c.mem.readU32(p + 4)];
		if (!entry || !w) return c.ret(ACMERR_NOTPOSSIBLE);
		if (cbwfx < wfxSize(w)) return c.ret(MMSYSERR_INVALPARAM);
		writeWfx(c, pwfx, w, cbwfx);
		writeFormatDetails(c, p, c.mem.readU32(p + 4), w, DRIVERS[entry.driver].support);
		return c.ret(MMSYSERR_NOERROR);
	}
	if (flags === 1) {
		// ACM_FORMATDETAILSF_FORMAT: describe the caller's format
		const w = readWfx(c, pwfx);
		const k = knownFormat(w);
		if (!k || (d >= 0 && !DRIVERS[d].tags.some((t) => t.tag === w.tag && t.valid(w)))) return c.ret(ACMERR_NOTPOSSIBLE);
		const idx = DRIVERS[k.driver].tags.find((t) => t.tag === w.tag)?.formats().findIndex((f) => sameFormat(f, w)) ?? -1;
		writeFormatDetails(c, p, idx >= 0 ? idx : 0, w, k.support);
		return c.ret(MMSYSERR_NOERROR);
	}
	c.ret(MMSYSERR_INVALFLAG);
});

const sameFormat = (a: Wfx, b: Wfx): boolean =>
	a.tag === b.tag && a.channels === b.channels && a.rate === b.rate && a.bits === b.bits && a.blockAlign === b.blockAlign;

const ENUMF_WFORMATTAG = 0x1_0000;
const ENUMF_NCHANNELS = 0x2_0000;
const ENUMF_NSAMPLESPERSEC = 0x4_0000;
const ENUMF_WBITSPERSAMPLE = 0x8_0000;
const ENUMF_CONVERT = 0x10_0000;
const ENUMF_SUGGEST = 0x20_0000;
const ENUMF_HARDWARE = 0x40_0000;
const ENUMF_INPUT = 0x80_0000;
const ENUMF_OUTPUT = 0x100_0000;

// the formats an enumeration with these restrictions lists, against the template format
function enumerate(d: number, flags: number, tpl: Wfx | null): Array<{ driver: number; index: number; w: Wfx }> {
	const out: Array<{ driver: number; index: number; w: Wfx }> = [];
	if (flags & (ENUMF_HARDWARE | ENUMF_INPUT | ENUMF_OUTPUT)) return out;
	for (const { driver, t } of tagsFor(d)) {
		t.formats().forEach((w, index) => {
			if (tpl) {
				if (flags & ENUMF_WFORMATTAG && w.tag !== tpl.tag) return;
				if (flags & ENUMF_NCHANNELS && w.channels !== tpl.channels) return;
				if (flags & ENUMF_NSAMPLESPERSEC && w.rate !== tpl.rate) return;
				if (flags & ENUMF_WBITSPERSAMPLE && w.bits !== tpl.bits) return;
				if (flags & ENUMF_CONVERT && converter(tpl, w) < 0) return;
				if (flags & ENUMF_SUGGEST) {
					const s = suggest(tpl, 0, null);
					if (!s || !sameFormat(s, w)) return;
				}
			}
			out.push({ driver, index, w });
		});
	}
	return out;
}

// ACMFORMATENUMCB(HACMDRIVERID, LPACMFORMATDETAILS, DWORD_PTR dwInstance, DWORD fdwSupport)
def(ACM, ['acmFormatEnumA', 'acmFormatEnumW'], 5, async (c) => {
	const [had, p, fn, inst, flags] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	const d = had !== 0 ? driverOf(had) : -1;
	if (had !== 0 && d < 0) return c.ret(MMSYSERR_INVALHANDLE);
	if (p === 0 || fn === 0 || c.mem.readU32(p) < 24) return c.ret(MMSYSERR_INVALPARAM);
	if (flags & 0xfe00_ffff) return c.ret(MMSYSERR_INVALFLAG);
	const [pwfx, cbwfx] = [c.mem.readU32(p + 16), c.mem.readU32(p + 20)];
	if (pwfx === 0) return c.ret(MMSYSERR_INVALPARAM);
	const tpl = flags & 0x3f_0000 ? readWfx(c, pwfx) : null;
	return enumWith(c, p, fn, inst, d, flags, tpl, cbwfx);
});

async function enumWith(c: CoverageCall, p: number, fn: number, inst: number, d: number, flags: number, tpl: Wfx | null, cbwfx: number): Promise<void> {
	const list = enumerate(d, flags, tpl);
	const pwfx = c.mem.readU32(p + 16);
	if (list.some((x) => wfxSize(x.w) > cbwfx)) return c.ret(MMSYSERR_INVALPARAM);
	for (const x of list) {
		writeWfx(c, pwfx, x.w, cbwfx);
		writeFormatDetails(c, p, x.index, x.w, DRIVERS[x.driver].support);
		if (!(await c.callGuest(fn, [hadidOf(x.driver), p, inst, DRIVERS[x.driver].support]))) break;
	}
	c.ret(MMSYSERR_NOERROR);
}

const SUGGESTF_NCHANNELS = 0x1_0000;
const SUGGESTF_NSAMPLESPERSEC = 0x2_0000;
const SUGGESTF_WBITSPERSAMPLE = 0x4_0000;
const SUGGESTF_WFORMATTAG = 0x8_0000;

// the destination a driver suggests for src, with the fields the flags pin taken from want
function suggest(src: Wfx, flags: number, want: Wfx | null): Wfx | null {
	const tag = flags & SUGGESTF_WFORMATTAG && want ? want.tag : WAVE_FORMAT_PCM;
	const ch = flags & SUGGESTF_NCHANNELS && want ? want.channels : src.channels;
	const rate = flags & SUGGESTF_NSAMPLESPERSEC && want ? want.rate : src.rate;
	let w: Wfx;
	if (tag === WAVE_FORMAT_PCM) {
		const bits = flags & SUGGESTF_WBITSPERSAMPLE && want ? want.bits : validPcm(src) ? src.bits : 16;
		w = pcm(rate, bits, ch);
	} else if (tag === WAVE_FORMAT_IMA_ADPCM) w = ima(rate, ch);
	else if (tag === WAVE_FORMAT_ADPCM) w = msadpcm(rate, ch);
	else if (tag === WAVE_FORMAT_ALAW || tag === WAVE_FORMAT_MULAW) w = g711(tag, rate, ch);
	else return null;
	if (flags & SUGGESTF_WBITSPERSAMPLE && want && w.bits !== want.bits) return null;
	return converter(src, w) >= 0 ? w : null;
}

def(ACM, 'acmFormatSuggest', 5, (c) => {
	const [had, pSrc, pDst, cbDst, flags] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	const d = had !== 0 ? driverOf(had) : -1;
	if (had !== 0 && d < 0) return c.ret(MMSYSERR_INVALHANDLE);
	if (pSrc === 0 || pDst === 0) return c.ret(MMSYSERR_INVALPARAM);
	if (flags & ~0xf_0000) return c.ret(MMSYSERR_INVALFLAG);
	const src = readWfx(c, pSrc);
	const w = suggest(src, flags, flags ? readWfx(c, pDst) : null);
	if (!w || (d >= 0 && converter(src, w) !== d)) return c.ret(ACMERR_NOTPOSSIBLE);
	if (cbDst < wfxSize(w)) return c.ret(MMSYSERR_INVALPARAM);
	writeWfx(c, pDst, w, cbDst);
	c.ret(MMSYSERR_NOERROR);
});

// ACMFORMATCHOOSE: cbStruct, fdwStyle, hwndOwner, pwfx, cbwfx, pszTitle, szFormatTag[48],
// szFormat[128], pszName, cchName, fdwEnum, pwfxEnum, hInstance, pszTemplateName, lCustData, pfnHook
def(ACM, ['acmFormatChooseA', 'acmFormatChooseW'], 1, (c) => {
	const p = c.arg(0);
	const u = c.wide ? 2 : 1;
	const size = 24 + (48 + 128) * u + 32;
	if (p === 0 || c.mem.readU32(p) < size) return c.ret(MMSYSERR_INVALPARAM);
	const [style, pwfx, cbwfx] = [c.mem.readU32(p + 4), c.mem.readU32(p + 12), c.mem.readU32(p + 16)];
	if (pwfx === 0) return c.ret(MMSYSERR_INVALPARAM);
	const tail = p + 24 + (48 + 128) * u;
	const [fdwEnum, pwfxEnum] = [c.mem.readU32(tail + 8), c.mem.readU32(tail + 12)];
	let w: Wfx | null = null;
	if (style & 0x40) {
		// ACMFORMATCHOOSE_STYLEF_INITTOWFXSTRUCT
		const init = readWfx(c, pwfx);
		if (knownFormat(init)) w = init;
	}
	if (!w) {
		const tpl = pwfxEnum !== 0 ? readWfx(c, pwfxEnum) : null;
		w = enumerate(-1, tpl ? fdwEnum : 0, tpl)[0]?.w ?? null;
	}
	if (!w) return c.ret(ACMERR_NOTPOSSIBLE);
	if (cbwfx < wfxSize(w)) return c.ret(MMSYSERR_INVALPARAM);
	writeWfx(c, pwfx, w, cbwfx);
	c.putStr(p + 24, tagName(w.tag), 48);
	c.putStr(p + 24 + 48 * u, formatText(w), 128);
	c.ret(MMSYSERR_NOERROR);
});

// ---------------------------------------------------------------------------
// conversion

const IMA_STEP = [
	7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173,
	190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066,
	2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818,
	18500, 20350, 22385, 24623, 27086, 29794, 32767,
];
const IMA_INDEX = [-1, -1, -1, -1, 2, 4, 6, 8];
const MS_ADAPT = [230, 230, 230, 230, 307, 409, 512, 614, 768, 614, 512, 409, 307, 230, 230, 230];

const clamp16 = (v: number): number => (v > 32767 ? 32767 : v < -32768 ? -32768 : v);

const imaNibble = (st: { pred: number; index: number }, n: number): number => {
	const step = IMA_STEP[st.index];
	let diff = step >> 3;
	if (n & 1) diff += step >> 2;
	if (n & 2) diff += step >> 1;
	if (n & 4) diff += step;
	st.pred = clamp16(n & 8 ? st.pred - diff : st.pred + diff);
	st.index = Math.min(88, Math.max(0, st.index + IMA_INDEX[n & 7]));
	return st.pred;
};

// one IMA ADPCM block to interleaved 16-bit samples
function imaDecodeBlock(b: Uint8Array, ch: number, spb: number, out: Int16Array): void {
	const st: Array<{ pred: number; index: number }> = [];
	for (let c = 0; c < ch; c++) {
		const pred = (b[c * 4] | (b[c * 4 + 1] << 8)) << 16 >> 16;
		st.push({ pred, index: Math.min(88, b[c * 4 + 2]) });
		out[c] = pred;
	}
	let pos = 4 * ch;
	for (let s = 1; s < spb; s += 8) {
		for (let c = 0; c < ch; c++) {
			for (let k = 0; k < 4; k++) {
				const byte = b[pos++];
				const i0 = s + k * 2;
				if (i0 < spb) out[i0 * ch + c] = imaNibble(st[c], byte & 0xf);
				if (i0 + 1 < spb) out[(i0 + 1) * ch + c] = imaNibble(st[c], byte >> 4);
			}
		}
	}
}

// interleaved 16-bit samples to one IMA ADPCM block; the step index carries across blocks
function imaEncodeBlock(pcmIn: Int16Array, ch: number, spb: number, index: number[], out: Uint8Array): void {
	const st: Array<{ pred: number; index: number }> = [];
	for (let c = 0; c < ch; c++) {
		const pred = pcmIn[c];
		st.push({ pred, index: index[c] });
		out[c * 4] = pred & 0xff;
		out[c * 4 + 1] = (pred >> 8) & 0xff;
		out[c * 4 + 2] = index[c];
		out[c * 4 + 3] = 0;
	}
	const enc = (s: { pred: number; index: number }, sample: number): number => {
		const step = IMA_STEP[s.index];
		let diff = sample - s.pred;
		let n = 0;
		if (diff < 0) {
			n = 8;
			diff = -diff;
		}
		if (diff >= step) {
			n |= 4;
			diff -= step;
		}
		if (diff >= step >> 1) {
			n |= 2;
			diff -= step >> 1;
		}
		if (diff >= step >> 2) n |= 1;
		imaNibble(s, n);
		return n;
	};
	let pos = 4 * ch;
	for (let s = 1; s < spb; s += 8) {
		for (let c = 0; c < ch; c++) {
			for (let k = 0; k < 4; k++) {
				const i0 = s + k * 2;
				const lo = i0 < spb ? enc(st[c], pcmIn[i0 * ch + c]) : 0;
				const hi = i0 + 1 < spb ? enc(st[c], pcmIn[(i0 + 1) * ch + c]) : 0;
				out[pos++] = lo | (hi << 4);
			}
		}
	}
	for (let c = 0; c < ch; c++) index[c] = st[c].index;
}

// one Microsoft ADPCM block to interleaved 16-bit samples
function msDecodeBlock(b: Uint8Array, ch: number, spb: number, coefs: Array<[number, number]>, out: Int16Array): void {
	const rd16 = (o: number): number => ((b[o] | (b[o + 1] << 8)) << 16) >> 16;
	const st: Array<{ c1: number; c2: number; delta: number; s1: number; s2: number }> = [];
	for (let c = 0; c < ch; c++) {
		const pi = Math.min(b[c], coefs.length - 1);
		st.push({
			c1: coefs[pi][0],
			c2: coefs[pi][1],
			delta: rd16(ch + c * 2),
			s1: rd16(3 * ch + c * 2),
			s2: rd16(5 * ch + c * 2),
		});
		out[c] = st[c].s2;
		out[ch + c] = st[c].s1;
	}
	let pos = 7 * ch;
	let nib = 0;
	for (let i = 2 * ch; i < spb * ch; i++) {
		const c = i % ch;
		const byte = b[pos];
		const n = nib === 0 ? byte >> 4 : byte & 0xf;
		if (nib === 1) pos++;
		nib ^= 1;
		const s = st[c];
		const signed = n & 8 ? n - 16 : n;
		const pred = clamp16(((s.s1 * s.c1 + s.s2 * s.c2) >> 8) + signed * s.delta);
		s.s2 = s.s1;
		s.s1 = pred;
		s.delta = Math.max(16, (MS_ADAPT[n] * s.delta) >> 8);
		out[i] = pred;
	}
}

const ulawDecode = (u: number): number => {
	u = ~u & 0xff;
	const t = (((u & 0x0f) << 3) + 0x84) << ((u & 0x70) >> 4);
	return u & 0x80 ? 0x84 - t : t - 0x84;
};
const ulawEncode = (s: number): number => {
	const sign = s < 0 ? 0x80 : 0;
	let v = Math.min(32635, Math.abs(s)) + 0x84;
	let exp = 7;
	for (let mask = 0x4000; (v & mask) === 0 && exp > 0; mask >>= 1) exp--;
	v = (v >> (exp + 3)) & 0x0f;
	return ~(sign | (exp << 4) | v) & 0xff;
};
const alawDecode = (a: number): number => {
	a ^= 0x55;
	let t = (a & 0x0f) << 4;
	const seg = (a & 0x70) >> 4;
	if (seg === 0) t += 8;
	else if (seg === 1) t += 0x108;
	else t = (t + 0x108) << (seg - 1);
	return a & 0x80 ? t : -t;
};
const alawEncode = (s: number): number => {
	s >>= 3;
	let mask = 0xd5;
	if (s < 0) {
		mask = 0x55;
		s = -s - 1;
	}
	const ends = [0x1f, 0x3f, 0x7f, 0xff, 0x1ff, 0x3ff, 0x7ff, 0xfff];
	let seg = 0;
	while (seg < 8 && s > ends[seg]) seg++;
	if (seg >= 8) return 0x7f ^ mask;
	const aval = (seg << 4) | (seg < 2 ? (s >> 1) & 0x0f : (s >> seg) & 0x0f);
	return aval ^ mask;
};

interface Stream {
	had: number;
	driver: number;
	src: Wfx;
	dst: Wfx;
	callbackType: number;
	callback: number;
	instance: number;
	async: boolean;
	// PCM resampler: position in source frames past the last kept frame
	t: number;
	last: number[] | null;
	// IMA encoder step index per channel
	imaIndex: number[];
}
const streams = new Map<number, Stream>();
let nextHas = 0x00ac_f004;
const prepared = new Map<number, { src: number; srcLen: number; dst: number; dstLen: number }>();

const notify = async (c: CoverageCall, has: number, s: Stream, msg: number, l1: number): Promise<void> => {
	if (!s.async) return;
	if (s.callbackType === 0x3_0000) await c.callGuest(s.callback, [has, msg, s.instance, l1, 0]);
	else if (s.callbackType === 0x1_0000) await c.callHle('user32.dll', 'PostMessageW', [s.callback, msg, has, l1]);
	else if (s.callbackType === 0x5_0000) await c.callHle('kernel32.dll', 'SetEvent', [s.callback]);
};

// acmStreamOpen(phas, had, pwfxSrc, pwfxDst, pwfltr, dwCallback, dwInstance, fdwOpen)
def(ACM, 'acmStreamOpen', 8, async (c) => {
	const [phas, had, pSrc, pDst, pFilter, cb, inst, flags] = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => c.arg(i));
	const query = (flags & 1) !== 0;
	if (flags & ~(0x7 | 0x7_0000)) return c.ret(MMSYSERR_INVALFLAG);
	if (pSrc === 0 || pDst === 0 || (!query && phas === 0)) return c.ret(MMSYSERR_INVALPARAM);
	if (phas !== 0) c.mem.writeU32(phas, 0);
	if (had !== 0 && driverOf(had) < 0) return c.ret(MMSYSERR_INVALHANDLE);
	const src = readWfx(c, pSrc);
	const dst = readWfx(c, pDst);
	const d = converter(src, dst);
	// no filter driver is installed
	if (d < 0 || pFilter !== 0 || (had !== 0 && driverOf(had) !== d)) return c.ret(ACMERR_NOTPOSSIBLE);
	const async = (flags & 2) !== 0;
	if (async && (flags & 0x7_0000) === 0) return c.ret(MMSYSERR_INVALFLAG);
	if (query) return c.ret(MMSYSERR_NOERROR);
	const has = nextHas;
	nextHas += 4;
	const s: Stream = {
		had,
		driver: d,
		src,
		dst,
		callbackType: flags & 0x7_0000,
		callback: cb,
		instance: inst,
		async,
		t: 0,
		last: null,
		imaIndex: new Array(dst.channels).fill(0),
	};
	streams.set(has, s);
	c.mem.writeU32(phas, has);
	await notify(c, has, s, MM_ACM_OPEN, 0);
	c.ret(MMSYSERR_NOERROR);
});

def(ACM, 'acmStreamClose', 2, async (c) => {
	const has = c.arg(0);
	const s = streams.get(has);
	if (!s) return c.ret(MMSYSERR_INVALHANDLE);
	if (c.arg(1) !== 0) return c.ret(MMSYSERR_INVALFLAG);
	streams.delete(has);
	await notify(c, has, s, MM_ACM_CLOSE, 0);
	c.ret(MMSYSERR_NOERROR);
});

def(ACM, 'acmStreamReset', 2, (c) => {
	const s = streams.get(c.arg(0));
	if (!s) return c.ret(MMSYSERR_INVALHANDLE);
	if (c.arg(1) !== 0) return c.ret(MMSYSERR_INVALFLAG);
	s.t = 0;
	s.last = null;
	s.imaIndex.fill(0);
	c.ret(MMSYSERR_NOERROR);
});

// the built-in drivers define no driver-specific stream messages
def(ACM, 'acmStreamMessage', 4, (c) => {
	if (!streams.has(c.arg(0))) return c.ret(MMSYSERR_INVALHANDLE);
	if (c.arg(1) < 0x4000) return c.ret(MMSYSERR_INVALPARAM); // below ACMDM_USER
	c.ret(MMSYSERR_NOTSUPPORTED);
});

const frameBytes = (w: Wfx): number => w.channels * (w.bits / 8);

// output bytes for cb input bytes (SOURCE) or input bytes for cb output bytes (DESTINATION), 0 when too small
function streamSize(s: Stream, cb: number, toDst: boolean): number {
	const { src, dst } = s;
	if (s.driver === 0) {
		if (toDst) {
			const frames = Math.floor(cb / src.blockAlign);
			return Math.ceil((frames * dst.rate) / src.rate) * dst.blockAlign;
		}
		const frames = Math.floor(cb / dst.blockAlign);
		return Math.floor((frames * src.rate) / dst.rate) * src.blockAlign;
	}
	const codec = src.tag === WAVE_FORMAT_PCM ? dst : src;
	const p = src.tag === WAVE_FORMAT_PCM ? src : dst;
	if (codec.spb) {
		const decode = codec === src;
		if (decode === toDst) return Math.floor(cb / codec.blockAlign) * codec.spb * frameBytes(p);
		return Math.floor(Math.floor(cb / frameBytes(p)) / codec.spb) * codec.blockAlign;
	}
	// G.711: one byte per sample against two
	const frames = Math.floor(cb / (toDst ? src.blockAlign : dst.blockAlign));
	return frames * (toDst ? dst.blockAlign : src.blockAlign);
}

def(ACM, 'acmStreamSize', 4, (c) => {
	const [has, cb, pOut, flags] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	const s = streams.get(has);
	if (!s) return c.ret(MMSYSERR_INVALHANDLE);
	if (pOut === 0) return c.ret(MMSYSERR_INVALPARAM);
	if (flags & ~1) return c.ret(MMSYSERR_INVALFLAG);
	const n = streamSize(s, cb, flags === 0);
	c.mem.writeU32(pOut, 0);
	if (n === 0) return c.ret(ACMERR_NOTPOSSIBLE);
	c.mem.writeU32(pOut, n);
	c.ret(MMSYSERR_NOERROR);
});

def(ACM, 'acmStreamPrepareHeader', 3, (c) => {
	const [has, p] = [c.arg(0), c.arg(1)];
	if (!streams.has(has)) return c.ret(MMSYSERR_INVALHANDLE);
	if (p === 0 || c.mem.readU32(p) < 84) return c.ret(MMSYSERR_INVALPARAM);
	if (c.arg(2) !== 0) return c.ret(MMSYSERR_INVALFLAG);
	const st = c.mem.readU32(p + 4);
	if (st & STATUSF_PREPARED) return c.ret(MMSYSERR_NOERROR);
	prepared.set(p, { src: c.mem.readU32(p + 12), srcLen: c.mem.readU32(p + 16), dst: c.mem.readU32(p + 28), dstLen: c.mem.readU32(p + 32) });
	c.mem.writeU32(p + 4, (st | STATUSF_PREPARED | STATUSF_DONE) >>> 0);
	c.ret(MMSYSERR_NOERROR);
});

def(ACM, 'acmStreamUnprepareHeader', 3, (c) => {
	const [has, p] = [c.arg(0), c.arg(1)];
	if (!streams.has(has)) return c.ret(MMSYSERR_INVALHANDLE);
	if (p === 0 || c.mem.readU32(p) < 84) return c.ret(MMSYSERR_INVALPARAM);
	if (c.arg(2) !== 0) return c.ret(MMSYSERR_INVALFLAG);
	const st = c.mem.readU32(p + 4);
	if (!(st & STATUSF_PREPARED)) return c.ret(ACMERR_UNPREPARED);
	if (st & STATUSF_INQUEUE) return c.ret(ACMERR_BUSY);
	const prep = prepared.get(p);
	// the buffers have to be the ones that were prepared
	if (prep && (prep.src !== c.mem.readU32(p + 12) || prep.dst !== c.mem.readU32(p + 28))) return c.ret(MMSYSERR_INVALPARAM);
	prepared.delete(p);
	c.mem.writeU32(p + 4, (st & ~STATUSF_PREPARED) >>> 0);
	c.ret(MMSYSERR_NOERROR);
});

// source bytes to per-channel sample frames scaled to 16 bits
const readFrames = (b: Uint8Array, w: Wfx, frames: number): Int16Array => {
	const out = new Int16Array(frames * w.channels);
	if (w.bits === 8) for (let i = 0; i < out.length; i++) out[i] = (b[i] - 128) << 8;
	else for (let i = 0; i < out.length; i++) out[i] = b[i * 2] | (b[i * 2 + 1] << 8);
	return out;
};
const writeFrames = (s: Int16Array, w: Wfx, out: Uint8Array): void => {
	if (w.bits === 8) for (let i = 0; i < s.length; i++) out[i] = (s[i] >> 8) + 128;
	else
		for (let i = 0; i < s.length; i++) {
			out[i * 2] = s[i] & 0xff;
			out[i * 2 + 1] = (s[i] >> 8) & 0xff;
		}
};
const remix = (s: Int16Array, from: number, to: number): Int16Array => {
	if (from === to) return s;
	const frames = s.length / from;
	const out = new Int16Array(frames * to);
	for (let i = 0; i < frames; i++) {
		if (to === 2) out[i * 2] = out[i * 2 + 1] = s[i];
		else out[i] = (s[i * 2] + s[i * 2 + 1]) >> 1;
	}
	return out;
};

// converts what fits; returns the bytes used on each side
function convert(s: Stream, src: Uint8Array, dstRoom: number, flags: number): { used: number; out: Uint8Array } {
	const START = 0x10;
	const END = 0x20;
	if (flags & START) {
		s.t = 0;
		s.last = null;
	}
	const { src: sf, dst: df } = s;
	if (s.driver === 0) {
		const n = Math.floor(src.length / sf.blockAlign);
		const frames = remix(readFrames(src, sf, n), sf.channels, df.channels);
		const ch = df.channels;
		const maxOut = Math.floor(dstRoom / df.blockAlign);
		if (sf.rate === df.rate) {
			const k = Math.min(n, maxOut);
			const out = new Uint8Array(k * df.blockAlign);
			writeFrames(frames.subarray(0, k * ch), df, out);
			return { used: k * sf.blockAlign, out };
		}
		// linear interpolation; frame -1 is the last frame of the previous buffer
		const step = sf.rate / df.rate;
		const f = (i: number, c: number): number => (i < 0 ? (s.last ? s.last[c] : frames[c]) : frames[Math.min(i, n - 1) * ch + c]);
		const res: number[] = [];
		let t = s.last ? s.t : Math.max(0, s.t);
		let count = 0;
		const lastIndex = flags & END ? n : n - 1;
		while (count < maxOut && n > 0) {
			const i = Math.floor(t);
			if (i + 1 > lastIndex) break;
			const fr = t - i;
			for (let c = 0; c < ch; c++) res.push(Math.round(f(i, c) + (f(i + 1, c) - f(i, c)) * fr));
			count++;
			t += step;
		}
		const consumed = Math.min(n, Math.floor(t) + 1);
		if (consumed > 0) s.last = Array.from({ length: ch }, (_, c) => f(consumed - 1, c));
		s.t = t - consumed;
		const out = new Uint8Array(count * df.blockAlign);
		writeFrames(Int16Array.from(res), df, out);
		return { used: consumed * sf.blockAlign, out };
	}
	if (sf.tag === WAVE_FORMAT_IMA_ADPCM || sf.tag === WAVE_FORMAT_ADPCM) {
		const ch = sf.channels;
		const blockOut = sf.spb * frameBytes(df);
		const blocks = Math.min(Math.floor(src.length / sf.blockAlign), Math.floor(dstRoom / blockOut));
		const out = new Uint8Array(blocks * blockOut);
		const pcmBlock = new Int16Array(sf.spb * ch);
		for (let b = 0; b < blocks; b++) {
			const blk = src.subarray(b * sf.blockAlign, (b + 1) * sf.blockAlign);
			if (sf.tag === WAVE_FORMAT_IMA_ADPCM) imaDecodeBlock(blk, ch, sf.spb, pcmBlock);
			else msDecodeBlock(blk, ch, sf.spb, sf.coefs, pcmBlock);
			writeFrames(pcmBlock, df, out.subarray(b * blockOut));
		}
		return { used: blocks * sf.blockAlign, out };
	}
	if (df.tag === WAVE_FORMAT_IMA_ADPCM) {
		const ch = df.channels;
		const fb = frameBytes(sf);
		let frames = Math.floor(src.length / fb);
		// a short last block is padded with silence when the caller ends the stream
		let blocks = Math.floor(frames / df.spb);
		if (flags & END && frames % df.spb) blocks++;
		blocks = Math.min(blocks, Math.floor(dstRoom / df.blockAlign));
		const all = readFrames(src, sf, frames);
		const out = new Uint8Array(blocks * df.blockAlign);
		const blk = new Int16Array(df.spb * ch);
		for (let b = 0; b < blocks; b++) {
			blk.fill(0);
			blk.set(all.subarray(b * df.spb * ch, Math.min(all.length, (b + 1) * df.spb * ch)));
			imaEncodeBlock(blk, ch, df.spb, s.imaIndex, out.subarray(b * df.blockAlign, (b + 1) * df.blockAlign));
		}
		frames = Math.min(frames, blocks * df.spb);
		return { used: frames * fb, out };
	}
	// G.711 in either direction, sample by sample
	const toPcm = sf.tag !== WAVE_FORMAT_PCM;
	const samples = Math.min(toPcm ? src.length : src.length >> 1, toPcm ? dstRoom >> 1 : dstRoom);
	const out = new Uint8Array(toPcm ? samples * 2 : samples);
	const law = toPcm ? sf.tag : df.tag;
	for (let i = 0; i < samples; i++) {
		if (toPcm) {
			const v = law === WAVE_FORMAT_MULAW ? ulawDecode(src[i]) : alawDecode(src[i]);
			out[i * 2] = v & 0xff;
			out[i * 2 + 1] = (v >> 8) & 0xff;
		} else {
			const v = ((src[i * 2] | (src[i * 2 + 1] << 8)) << 16) >> 16;
			out[i] = law === WAVE_FORMAT_MULAW ? ulawEncode(v) : alawEncode(v);
		}
	}
	return { used: toPcm ? samples : samples * 2, out };
}

// ACMSTREAMHEADER: cbStruct, fdwStatus, dwUser, pbSrc, cbSrcLength, cbSrcLengthUsed, dwSrcUser,
// pbDst, cbDstLength, cbDstLengthUsed, dwDstUser, dwReservedDriver[10]
def(ACM, 'acmStreamConvert', 3, async (c) => {
	const [has, p, flags] = [c.arg(0), c.arg(1), c.arg(2)];
	const s = streams.get(has);
	if (!s) return c.ret(MMSYSERR_INVALHANDLE);
	if (p === 0 || c.mem.readU32(p) < 84) return c.ret(MMSYSERR_INVALPARAM);
	if (flags & ~0x34) return c.ret(MMSYSERR_INVALFLAG);
	const st = c.mem.readU32(p + 4);
	if (!(st & STATUSF_PREPARED)) return c.ret(ACMERR_UNPREPARED);
	if (st & STATUSF_INQUEUE) return c.ret(ACMERR_BUSY);
	const [pSrc, srcLen, pDst, dstLen] = [c.mem.readU32(p + 12), c.mem.readU32(p + 16), c.mem.readU32(p + 28), c.mem.readU32(p + 32)];
	const prep = prepared.get(p);
	if (prep && (srcLen > prep.srcLen || dstLen > prep.dstLen)) return c.ret(MMSYSERR_INVALPARAM);
	c.mem.writeU32(p + 4, (st & ~STATUSF_DONE) >>> 0);
	const r = convert(s, srcLen > 0 ? c.mem.readBytes(pSrc, srcLen).slice() : new Uint8Array(0), dstLen, flags);
	if (r.out.length) c.mem.writeBytes(pDst, r.out);
	c.mem.writeU32(p + 20, r.used);
	c.mem.writeU32(p + 36, r.out.length);
	c.mem.writeU32(p + 4, (st | STATUSF_DONE) >>> 0);
	await notify(c, has, s, MM_ACM_DONE, p);
	c.ret(MMSYSERR_NOERROR);
});
