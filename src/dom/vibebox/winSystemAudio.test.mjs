import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const {
	WIN_AUDIO_EDITIONS,
	WinSystemAudio,
	getWinSoundUrl,
	normalizeWinAudioEdition,
} = await import('./winSystemAudio.ts');

const __dirname = dirname(fileURLToPath(import.meta.url));
const publicDir = resolve(__dirname, '../../../public');
const manifestPath = join(publicDir, 'sounds/windows-real/manifest.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));

const ALL_EVENTS = [
	'startup',
	'shutdown',
	'logon',
	'logoff',
	'default',
	'ding',
	'exclamation',
	'critical',
	'error',
	'asterisk',
	'notify',
	'balloon',
	'menuPopup',
	'navClick',
	'recycle',
	'hardwareInsert',
	'hardwareRemove',
	'deviceConnect',
	'deviceDisconnect',
	'uac',
	'maximize',
	'minimize',
];

test('normalizeWinAudioEdition maps presets, loose names, and 16-bit editions accurately', () => {
	const cases = [
		['win31', 'win31'],
		['win311', 'win31'],
		['Windows 3.11', 'win31'],
		['win30', 'win31'],
		['win101', 'win31'],
		['vibedos-win101', 'win31'],
		['Windows 1.01', 'win31'],
		['win203', 'win31'],
		['win95', 'win95'],
		['Windows 95', 'win95'],
		['win98', 'win98'],
		['Windows 98 SE', 'win98'],
		['winme', 'winme'],
		['Windows Me', 'winme'],
		['windows-me', 'winme'],
		['me', 'winme'],
		['winnt4', 'winnt4'],
		['nt4', 'winnt4'],
		['Windows NT 4.0', 'winnt4'],
		['win2k', 'win2k'],
		['Windows 2000', 'win2k'],
		['vibedos-win2k-smp', 'win2k'],
		['winxp', 'winxp'],
		['xp', 'winxp'],
		['Windows XP', 'winxp'],
		['sandboxp', 'winxp'],
		['win7', 'win7'],
		['tiny7', 'win7'],
		['vibedos-tiny7', 'win7'],
		['Windows 7', 'win7'],
		['vista', 'win7'],
		['win81', 'win81'],
		['tiny81', 'win81'],
		['vibedos-tiny81', 'win81'],
		['Windows 8.1', 'win81'],
		['Windows 8', 'win81'],
		['win10', 'win10'],
		['tiny10', 'win10'],
		['vibedos-tiny10', 'win10'],
		['Windows 10', 'win10'],
		['win11', 'win11'],
		['tiny11', 'win11'],
		['vibedos-tiny11', 'win11'],
		['Windows 11', 'win11'],
		['win11-22631', 'win11'],
		['', 'win10'],
		[null, 'win10'],
		[undefined, 'win10'],
	];

	for (const [input, expected] of cases) {
		assert.equal(
			normalizeWinAudioEdition(input),
			expected,
			`expected normalizeWinAudioEdition(${JSON.stringify(input)}) === ${expected}`,
		);
	}
});

test('Windows 10 and Windows 8.1 have no startup, logon, logoff, shutdown, or menuPopup sounds by default', () => {
	const silentModernEvents = ['startup', 'logon', 'logoff', 'shutdown', 'menuPopup', 'minimize', 'maximize'];
	for (const ed of ['win10', 'tiny10', 'vibedos-tiny10', 'win81', 'tiny81', 'vibedos-tiny81']) {
		for (const ev of silentModernEvents) {
			assert.equal(
				getWinSoundUrl(ed, ev),
				null,
				`${ed} ${ev} must be silent (null), got ${getWinSoundUrl(ed, ev)}`,
			);
		}
		assert.equal(getWinSoundUrl(ed, 'default'), '/sounds/windows-real/win11/background.wav');
		assert.equal(getWinSoundUrl(ed, 'critical'), '/sounds/windows-real/win11/foreground.wav');
		assert.equal(getWinSoundUrl(ed, 'notify'), '/sounds/windows-real/win11/notify.wav');
		assert.equal(getWinSoundUrl(ed, 'uac'), '/sounds/windows-real/win11/foreground.wav');
		assert.equal(getWinSoundUrl(ed, 'hardwareInsert'), '/sounds/windows-real/win11/hardware-insert.wav');
		assert.equal(getWinSoundUrl(ed, 'hardwareRemove'), '/sounds/windows-real/win11/hardware-remove.wav');
		assert.equal(getWinSoundUrl(ed, 'recycle'), '/sounds/windows-real/win7/recycle.wav');
		assert.equal(getWinSoundUrl(ed, 'navClick'), '/sounds/windows-real/win7/nav-click.wav');
	}
});

test('Windows 11 plays only its own startup chime and leaves logon/logoff/shutdown/menuPopup silent', () => {
	for (const ed of ['win11', 'tiny11', 'vibedos-tiny11']) {
		assert.equal(getWinSoundUrl(ed, 'startup'), '/sounds/windows-real/win11/startup.wav');
		for (const ev of ['logon', 'logoff', 'shutdown', 'menuPopup', 'minimize', 'maximize']) {
			assert.equal(getWinSoundUrl(ed, ev), null, `${ed} ${ev} must be silent`);
		}
	}
});

test('Classic and Windows 7 editions map their authentic startup and shutdown sounds', () => {
	const expectedStartup = {
		win31: '/sounds/windows-real/win31/tada.wav',
		win95: '/sounds/windows-real/win95/startup.wav',
		win98: '/sounds/windows-real/win98/startup.wav',
		winme: '/sounds/windows-real/winme/startup.wav',
		winnt4: '/sounds/windows-real/winnt4/logon.wav',
		win2k: '/sounds/windows-real/win2k/logon.wav',
		winxp: '/sounds/windows-real/winxp/startup.wav',
		win7: '/sounds/windows-real/win7/startup.wav',
		tiny7: '/sounds/windows-real/win7/startup.wav',
	};
	const expectedShutdown = {
		win31: '/sounds/windows-real/win31/chimes.wav',
		win95: '/sounds/windows-real/win31/chimes.wav',
		win98: '/sounds/windows-real/win98/logoff.wav',
		winme: '/sounds/windows-real/winme/logoff.wav',
		winnt4: '/sounds/windows-real/winnt4/logoff.wav',
		win2k: '/sounds/windows-real/win2k/logoff.wav',
		winxp: '/sounds/windows-real/winxp/shutdown.wav',
		win7: '/sounds/windows-real/win7/shutdown.wav',
		tiny7: '/sounds/windows-real/win7/shutdown.wav',
	};

	for (const [ed, url] of Object.entries(expectedStartup)) {
		assert.equal(getWinSoundUrl(ed, 'startup'), url, `${ed} startup mismatch`);
	}
	for (const [ed, url] of Object.entries(expectedShutdown)) {
		assert.equal(getWinSoundUrl(ed, 'shutdown'), url, `${ed} shutdown mismatch`);
	}
});

test('winSystemAudio.ts matches public/sounds/windows-real/manifest.json 1:1 and every WAV exists on disk', () => {
	assert.deepEqual(Object.keys(manifest.editions).sort(), [...WIN_AUDIO_EDITIONS].sort());

	for (const edition of WIN_AUDIO_EDITIONS) {
		const manifestMap = manifest.editions[edition];
		assert.ok(manifestMap && typeof manifestMap === 'object', `missing manifest edition ${edition}`);

		for (const event of ALL_EVENTS) {
			const codeUrl = getWinSoundUrl(edition, event);
			const manifestUrl = manifestMap[event] ?? null;
			assert.equal(
				codeUrl,
				manifestUrl,
				`mismatch between winSystemAudio.ts and manifest.json for ${edition}.${event}`,
			);
			if (codeUrl !== null) {
				assert.ok(codeUrl.startsWith('/sounds/windows-real/'), `unexpected url ${codeUrl}`);
				const diskPath = join(publicDir, codeUrl.slice(1));
				assert.ok(existsSync(diskPath), `missing WAV file on disk: ${diskPath}`);
			}
		}
	}
});

test('WinSystemAudio.play no-ops on unmapped win10 startup event', () => {
	const audio = new WinSystemAudio({ volume: 0.8, muted: false });
	assert.equal(audio.play('win10', 'startup'), false);
	assert.equal(audio.play('tiny10', 'startup'), false);
	assert.equal(audio.play('win81', 'startup'), false);
	assert.equal(audio.play('tiny81', 'startup'), false);
	audio.dispose();
});

test('WinSystemAudio handles suspended AudioContext and Firefox autoplay rejections without unhandled rejections', async () => {
	const prevAudioContext = globalThis.AudioContext;
	const prevFetch = globalThis.fetch;
	const unhandled = [];
	const onUnhandled = (reason) => unhandled.push(reason);
	process.on('unhandledRejection', onUnhandled);

	let allowResume = false;
	let throwSyncResume = false;
	let resumeCalls = 0;
	let bufferStarts = 0;
	let oscStarts = 0;
	let fetchCalls = 0;

	class FakeAudioContext {
		constructor() {
			this.state = 'suspended';
			this.currentTime = 0;
			this.destination = {};
		}
		createGain() {
			return {
				gain: {
					value: 1,
					setValueAtTime: () => {},
					linearRampToValueAtTime: () => {},
					exponentialRampToValueAtTime: () => {},
					cancelScheduledValues: () => {},
					setTargetAtTime: () => {},
				},
				connect: () => {},
				disconnect: () => {},
			};
		}
		createBiquadFilter() {
			return {
				type: 'bandpass',
				frequency: { setValueAtTime: () => {} },
				Q: { setValueAtTime: () => {} },
				connect: () => {},
				disconnect: () => {},
			};
		}
		createOscillator() {
			return {
				type: 'square',
				frequency: { setValueAtTime: () => {} },
				connect: () => {},
				disconnect: () => {},
				start: () => {
					oscStarts++;
				},
				stop: () => {},
				onended: null,
			};
		}
		createBufferSource() {
			return {
				buffer: null,
				connect: () => {},
				disconnect: () => {},
				start: () => {
					bufferStarts++;
				},
				stop: () => {},
				onended: null,
			};
		}
		async decodeAudioData() {
			return { duration: 0.25 };
		}
		resume() {
			resumeCalls++;
			if (throwSyncResume) {
				throw new Error('NotAllowedError: synchronous autoplay block');
			}
			if (!allowResume) {
				return Promise.reject(new Error('NotAllowedError: autoplay blocked'));
			}
			this.state = 'running';
			return Promise.resolve();
		}
		close() {
			this.state = 'closed';
			return Promise.reject(new Error('AlreadyClosed'));
		}
	}

	globalThis.AudioContext = FakeAudioContext;
	globalThis.fetch = async () => {
		fetchCalls++;
		return {
			ok: true,
			status: 200,
			arrayBuffer: async () => new ArrayBuffer(16),
		};
	};

	try {
		const audio = new WinSystemAudio({ volume: 0.75, muted: false });

		// 1. Autoplay blocked (rejected Promise from resume()): must not throw, must not schedule nodes, must not leak unhandled rejections.
		assert.equal(audio.resume(), true);
		assert.equal(audio.play('win11', 'startup'), true);
		assert.equal(audio.playPcSpeakerBeep(750, 100), true);
		await new Promise((r) => setTimeout(r, 15));
		assert.equal(unhandled.length, 0);
		assert.equal(bufferStarts, 0);
		assert.equal(oscStarts, 0);
		assert.equal(fetchCalls, 1, 'WAV should still preload/decode while suspended');

		// 2. Synchronous throw from resume() must also be swallowed cleanly.
		throwSyncResume = true;
		assert.equal(audio.resume(), true);
		assert.equal(audio.play('win11', 'startup'), true);
		assert.equal(audio.playPcSpeakerBeep(750, 100), true);
		await new Promise((r) => setTimeout(r, 15));
		assert.equal(unhandled.length, 0);
		assert.equal(bufferStarts, 0);
		assert.equal(oscStarts, 0);

		// 3. Once user gesture allows resume(), cached WAV and PC speaker beep play cleanly without refetching.
		throwSyncResume = false;
		allowResume = true;
		assert.equal(audio.play('win11', 'startup'), true);
		await new Promise((r) => setTimeout(r, 15));
		assert.equal(bufferStarts, 1);
		assert.equal(fetchCalls, 1, 'cached WAV buffer should be reused after resume');

		assert.equal(audio.playPcSpeakerBeep(880, 80), true);
		assert.equal(oscStarts, 1);
		assert.ok(resumeCalls >= 4);

		// 4. dispose() handles rejected close() cleanly.
		audio.dispose();
		await new Promise((r) => setTimeout(r, 15));
		assert.equal(unhandled.length, 0);
	} finally {
		process.off('unhandledRejection', onUnhandled);
		globalThis.AudioContext = prevAudioContext;
		globalThis.fetch = prevFetch;
	}
});
