// Makes the v86 state images that let the Emulator (src/dom/emulator.ts) open its local systems
// already booted: scripts/v86/states/<machine>.bin.zst and the manifest states.json.
//
// For each machine it boots the vendored core, BIOS and image in headless Chromium with the
// Emulator's options, answers what a cold boot asks, waits for the prompt or desktop, saves the
// state and compresses it with zstd. A state carries the machine's disk, so the Emulator does not
// download the image when it restores one.
//
// A guest keeps its own clock in memory (DOS a day count, Linux its timekeeper), set from the
// real time clock when it booted, so a restored guest would show the time the state was made.
// The machine is booted a second time with the page clock set far back, and the memory words
// that hold the boot time in both runs are the guest's clock. states.json lists them, and the
// Emulator moves them forward by the age of the state when it restores one (DOS guests also get
// their BIOS tick count set). Each state is then restored with the page clock set far ahead,
// its clock corrected, and checked: typing a command runs it, and a guest that can print the
// date prints the shifted one.
//
// Usage:
//   node tooling/make-v86-states.mjs [--port 8611] [--cdp-port 9611] [machine ...]
//   node tooling/make-v86-states.mjs --check    states.json matches the vendored files
// Needs zstd on PATH and the Playwright Chromium of tooling/cdp-browser.mjs.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser, openPage, pause } from './cdp-browser.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const v86 = join(root, 'scripts/v86');
const out = join(v86, 'states');
const argv = process.argv.slice(2);
const option = (name, fallback) => {
	const index = argv.indexOf(name);
	return index !== -1 && argv[index + 1] != null ? argv[index + 1] : fallback;
};
const optionValues = new Set(['--port', '--cdp-port'].flatMap((name) => (argv.includes(name) ? [option(name)] : [])));

// the Emulator's machine options (src/dom/emulator.ts), which a state must match
const memorySize = 64 * 1024 * 1024;
const vgaMemorySize = 8 * 1024 * 1024;

// the last non-empty line of the text screen
const lastLine = `(text().split('\\n').map((l) => l.trimEnd()).filter(Boolean).at(-1) || '')`;

// kind: how a restore is checked. dos: DATE and TIME print the date and time; linux: date +%s
// prints it; keys: KEYS change the screen. restored: what shows a restored machine is up, when it
// differs from ready. bda: a DOS underneath, whose BIOS tick count is the time of day
const machines = {
	freedos: { disk: 'fda', image: 'freedos722.img', kind: 'dos', ready: `${lastLine}.endsWith('A:\\\\>')` },
	msdos4: {
		disk: 'fda',
		image: 'msdos4.img',
		kind: 'dos',
		ready: `${lastLine}.endsWith('A>')`,
		answers: [
			['Enter new date', '\n'],
			['Enter new time', '\n'],
		],
	},
	// the MS-DOS Executive, on MS-DOS 3.30. A down arrow moves its file selection. Its DOS prompt
	// runs in a graphics window, so the date cannot be read as text: dayCopy names the day word that
	// is MS-DOS's copy (the third), found by restoring with the clock 37 days ahead and reading the
	// date in Calendar (2026-11-25)
	windows1: {
		disk: 'fda',
		image: 'windows101.img',
		kind: 'keys',
		bda: true,
		ready: `stable('640x350', 1500)`,
		restored: `screenHash().startsWith('640x350:')`,
		keys: [0x50, 0xd0],
		dayCopy: 2,
		dayWords: 4,
	},
	// the desktop with its taskbar (the green Menu button), drawn and still; the Windows key opens
	// the menu. KolibriOS reads the real time clock itself and keeps no clock word
	kolibri: {
		disk: 'fda',
		image: 'kolibri.img',
		kind: 'keys',
		ready: `stable('1024x768', 3000) && taskbar()`,
		restored: 'taskbar()',
		keys: [0xe0, 0x5b, 0xe0, 0xdb],
		timeout: 120000,
	},
	linux: { disk: 'cdrom', image: 'linux.iso', kind: 'linux', ready: `${lastLine}.endsWith('/root%')` },
	// the 9p mount message comes after the first prompt
	linux3: { disk: 'cdrom', image: 'linux3.iso', kind: 'linux', ready: `/~%/.test(${lastLine})`, settle: 4000 },
};

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const fileSha = (path) => sha256(readFileSync(path));
const core = () => ({
	'libv86.js': fileSha(join(v86, 'libv86.js')),
	'v86.wasm': fileSha(join(v86, 'v86.wasm')),
	'seabios.bin': fileSha(join(v86, 'bios/seabios.bin')),
	'vgabios.bin': fileSha(join(v86, 'bios/vgabios.bin')),
});

if (argv.includes('--check')) {
	const manifest = JSON.parse(readFileSync(join(out, 'states.json'), 'utf8'));
	const problems = [];
	for (const [name, hash] of Object.entries(core()))
		if (manifest.core[name] !== hash) problems.push(`${name} changed since the states were made`);
	for (const [name, machine] of Object.entries(manifest.machines)) {
		if (fileSha(join(v86, 'images', machine.image)) !== machine.imageSha256)
			problems.push(`${machine.image} changed since ${name}'s state was made`);
		const state = join(out, machine.file);
		if (!existsSync(state) || fileSha(state) !== machine.sha256)
			problems.push(`${machine.file} does not match states.json`);
	}
	for (const problem of problems) console.error(problem);
	if (problems.length) {
		console.error('Run node tooling/make-v86-states.mjs to make the states again.');
		process.exit(1);
	}
	console.log(`v86 states: ${Object.keys(manifest.machines).length} match the vendored core and images`);
	process.exit(0);
}

const names = argv.filter((arg) => !arg.startsWith('--') && !optionValues.has(arg));
for (const name of names) if (!machines[name]) throw Error(`unknown machine ${name}`);
const selected = names.length ? names : Object.keys(machines);
const port = Number(option('--port', '8611'));
const cdpPort = Number(option('--cdp-port', '9611'));

// the probe page: the core, a screen, and helpers the checks evaluate
const probe = `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#000">
<div id="screen"><div></div><canvas></canvas></div>
<script src="/scripts/v86/libv86.js"></script>
<script>
window.boot = (options) => {
	const base = '/scripts/v86/';
	window.t0 = performance.now();
	window.vm = new V86({ wasm_path: base + 'v86.wasm', bios: { url: base + 'bios/seabios.bin' }, vga_bios: { url: base + 'bios/vgabios.bin' },
		screen_container: document.getElementById('screen'), screen: { use_graphical_text: true, scale: 1 },
		memory_size: ${memorySize}, vga_memory_size: ${vgaMemorySize}, autostart: true, ...options });
	window.loaded = new Promise((done) => vm.add_listener('emulator-loaded', done));
};
window.text = () => vm.screen_adapter.get_text_screen().join('\\n');
window.screenHash = () => { const c = document.querySelector('canvas'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let h = 0; for (let i = 0; i < d.length; i += 16) h = (h * 31 + d[i] + d[i + 1] * 7 + d[i + 2] * 13) | 0; return c.width + 'x' + c.height + ':' + h; };
window.stable = (mode, ms) => { const h = screenHash(); const now = performance.now(); if (!h.startsWith(mode + ':')) { window.seen = null; return false; } if (!window.seen || window.seen.h !== h) { window.seen = { h, t: now }; return false; } return now - window.seen.t >= ms; };
window.taskbar = () => { const [r, g] = document.querySelector('canvas').getContext('2d').getImageData(20, 753, 1, 1).data; return g > 100 && r < 80; };
// memory words that hold the time T (ms since 1970) in one of the clock kinds
window.clockWords = (t) => {
	const mem = vm.v86.cpu.mem8;
	const view = new DataView(mem.buffer, mem.byteOffset, mem.byteLength);
	const found = { day1980: [], sec: [], negsec: [], ns: [], negns: [] };
	const day = Math.floor(t / 86400000) - 3652;
	const hi = t / 1000 + 5, lo = t / 1000 - 900;
	for (let at = 0; at + 1 < mem.length; at++) if (view.getUint16(at, true) === day) found.day1980.push(at);
	for (let at = 0; at + 8 <= mem.length; at += 4) {
		const u = view.getUint32(at, true), s = view.getInt32(at, true);
		if (u >= lo && u <= hi) found.sec.push(at);
		if (-s >= lo && -s <= hi) found.negsec.push(at);
		const wide = Number(view.getBigInt64(at, true)) / 1e9;
		if (wide >= lo && wide <= hi) found.ns.push(at);
		if (-wide >= lo && -wide <= hi) found.negns.push(at);
	}
	return found;
};
// the Emulator's clock correction (src/dom/emulator.ts correctClock), the same arithmetic
window.correctClock = (clock, bda, savedAt, now) => {
	const mem = vm.v86.cpu.mem8;
	const view = new DataView(mem.buffer, mem.byteOffset, mem.byteLength);
	const seconds = Math.round((now - savedAt) / 1000);
	const days = Math.floor(now / 86400000) - Math.floor(savedAt / 86400000);
	const ns = BigInt(seconds) * 1000000000n;
	for (const at of clock.day1980 ?? []) view.setUint16(at, view.getUint16(at, true) + days, true);
	for (const at of clock.sec ?? []) view.setUint32(at, view.getUint32(at, true) + seconds, true);
	for (const at of clock.negsec ?? []) view.setInt32(at, view.getInt32(at, true) - seconds, true);
	for (const at of clock.ns ?? []) view.setBigInt64(at, view.getBigInt64(at, true) + ns, true);
	for (const at of clock.negns ?? []) view.setBigInt64(at, view.getBigInt64(at, true) - ns, true);
	if (bda) {
		view.setUint32(0x46c, Math.floor(((now / 1000) % 86400) * 1193180 / 65536), true);
		mem[0x470] = 0;
	}
};
window.putState = async (name) => { const b = await vm.save_state(); await fetch('/states/' + name, { method: 'PUT', body: b }); return b.byteLength; };
</script>`;

const work = join(tmpdir(), `vibeos-v86-states-${process.pid}`);
mkdirSync(work, { recursive: true });
const types = { '.js': 'text/javascript', '.wasm': 'application/wasm' };
const server = createServer((request, response) => {
	const path = decodeURIComponent(new URL(request.url, 'http://x').pathname);
	if (request.method === 'PUT' && path.startsWith('/states/')) {
		const chunks = [];
		request.on('data', (chunk) => chunks.push(chunk));
		request.on('end', () => {
			writeFileSync(join(work, path.slice(8).replace(/[^\w.-]/g, '')), Buffer.concat(chunks));
			response.writeHead(204).end();
		});
		return;
	}
	if (path === '/probe.html') return response.writeHead(200, { 'content-type': 'text/html' }).end(probe);
	let file = null;
	if (path.startsWith('/states/')) file = join(work, path.slice(8).replace(/[^\w.-]/g, ''));
	else if (path.startsWith('/scripts/v86/') && !path.includes('..')) file = join(v86, path.slice(13));
	if (!file || !existsSync(file) || !statSync(file).isFile()) return response.writeHead(404).end();
	response
		.writeHead(200, {
			'content-type': types[extname(file)] ?? 'application/octet-stream',
			'cache-control': 'no-store',
		})
		.end(readFileSync(file));
});
await new Promise((done, fail) => server.once('error', fail).listen(port, '127.0.0.1', done));

const browser = await launchBrowser(cdpPort, 'v86-states');
const disks = (machine, zero) => {
	const size = statSync(join(v86, 'images', machine.image)).size;
	return {
		[machine.disk]: zero
			? `{ buffer: new ArrayBuffer(${size}), size: ${size} }`
			: `{ url: '/scripts/v86/images/${machine.image}', size: ${size} }`,
	};
};
const options = (entries) =>
	`{ ${Object.entries(entries)
		.map(([key, value]) => `${key}: ${value}`)
		.join(', ')} }`;

// a page whose Date.now runs OFFSET ms from the real clock (the RTC of v86 reads Date.now)
const newPage = async (offset) => {
	const page = await openPage(browser.endpoint, { width: 1024, height: 768 });
	if (offset)
		await page.send('Page.addScriptToEvaluateOnNewDocument', {
			source: `{const real = Date.now.bind(Date); Date.now = () => real() + ${offset};}`,
		});
	await page.goto(`http://127.0.0.1:${port}/probe.html`);
	await page.waitFor('typeof V86 === "function"', 'the v86 core');
	return page;
};
const waitReady = async (page, machine, timeout, onTick) => {
	const end = Date.now() + timeout;
	while (Date.now() < end) {
		if (
			await page.eval(
				`(() => { try { return !!(${machine.ready}) && vm.is_running(); } catch { return false; } })()`
			)
		)
			return page.eval('performance.now() - t0');
		if (onTick) await onTick();
		await pause(30);
	}
	throw Error(`not ready after ${timeout} ms`);
};
const screenText = (page) => page.eval(`(() => { try { return text(); } catch { return ''; } })()`);

// boot NAME cold with the page clock OFFSET ms away, save its state as FILE; the clock words and the save time
const bootAndSave = async (name, offset, file) => {
	const machine = machines[name];
	const page = await newPage(offset);
	try {
		await page.eval(`boot(${options(disks(machine, false))})`);
		const pending = [...(machine.answers ?? [])];
		const ready = await waitReady(page, machine, machine.timeout ?? 60000, async () => {
			if (pending.length && (await screenText(page)).includes(pending[0][0]))
				await page.eval(`vm.keyboard_send_text(${JSON.stringify(pending.shift()[1])})`);
		});
		await pause(machine.settle ?? 1500);
		await page.eval('vm.stop()');
		await pause(100);
		const savedAt = await page.eval('Date.now()');
		const words = await page.eval(`clockWords(${savedAt})`);
		await page.eval(`putState(${JSON.stringify(file)})`);
		if (page.errors.length) throw Error(page.errors.join('\n'));
		return { ready, savedAt, words };
	} finally {
		await page.close();
	}
};

// parse DOS's "Current date is Sat 11-21-2026" and "Current time is  6:51:29.28 pm" as UTC ms
const dosTime = (text) => {
	const date = [...text.matchAll(/Current date is \w+ (\d\d)-(\d\d)-(\d{2,4})/g)].at(-1);
	const time = [...text.matchAll(/Current time is\s+(\d+):(\d\d):(\d\d)\.\d\d\s*([ap])?/g)].at(-1);
	if (!date || !time) return null;
	const year = Number(date[3]) < 100 ? 1900 + Number(date[3]) + (Number(date[3]) < 80 ? 100 : 0) : Number(date[3]);
	let hours = Number(time[1]) % 12;
	if (time[4] === 'p') hours += 12;
	if (!time[4]) hours = Number(time[1]);
	return Date.UTC(year, Number(date[1]) - 1, Number(date[2]), hours, Number(time[2]), Number(time[3]));
};

// restore FILE with the page clock OFFSET ms away and the clock corrected, and check the guest
const restoreAndCheck = async (name, file, entry, offset) => {
	const machine = machines[name];
	const page = await newPage(offset);
	try {
		await page.eval(
			`boot({ ...${options(disks(machine, true))}, autostart: false, preserve_mac_from_state_image: true })`
		);
		await page.eval('loaded');
		const started = await page.eval(`(async () => {
			const response = await fetch('/states/${file}');
			const data = await response.arrayBuffer();
			await vm.restore_state(data);
			correctClock(${JSON.stringify(entry.clock)}, ${entry.bda}, ${entry.savedAt}, Date.now());
			vm.run();
			return performance.now() - t0;
		})()`);
		const restored = await waitReady(page, { ready: machine.restored ?? machine.ready }, 15000);
		const now = await page.eval('Date.now()');
		const type = async (keys) => {
			await page.eval(`vm.keyboard_send_text(${JSON.stringify(keys)})`);
			await pause(800);
		};
		const result = { started: Math.round(started), restored: Math.round(restored) };
		if (machine.kind === 'dos') {
			for (const keys of ['date\n', '\n', 'time\n', '\n', 'echo typed\n']) await type(keys);
			const text = await screenText(page);
			const guest = dosTime(text);
			result.typed = /^typed\s*$/m.test(text);
			result.clockError = guest == null ? null : Math.round((guest - now) / 1000);
		} else if (machine.kind === 'linux') {
			// two readings 3 s apart: the clock is right and keeps running at the right rate
			await type('date +%s; sleep 3; date +%s; echo X$((6*7))\n');
			await pause(3500);
			const text = await screenText(page);
			const seconds = [...text.matchAll(/^(\d{9,11})\s*$/gm)].slice(-2).map((match) => Number(match[1]));
			result.typed = /^X42\s*$/m.test(text);
			result.clockError = seconds.length === 2 ? Math.round(seconds[0] - now / 1000) : null;
			result.sleep3 = seconds.length === 2 ? seconds[1] - seconds[0] : null;
			if (result.sleep3 == null || Math.abs(result.sleep3 - 3) > 1) result.typed = false;
		} else {
			const before = await page.eval('screenHash()');
			await page.eval(`vm.keyboard_send_scancodes(${JSON.stringify(machine.keys)})`);
			await pause(1500);
			result.typed = (await page.eval('screenHash()')) !== before && (await page.eval('vm.is_running()'));
		}
		if (page.errors.length) throw Error(page.errors.join('\n'));
		return result;
	} finally {
		await page.close();
	}
};

// the words that hold the time in both runs, by kind (kinds with none are left out)
const intersect = (a, b) => {
	const clock = {};
	for (const kind of Object.keys(a)) {
		const other = new Set(b[kind]);
		const words = a[kind].filter((at) => other.has(at));
		if (words.length) clock[kind] = words;
	}
	return clock;
};

const manifestPath = join(out, 'states.json');
const previous = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : null;
const manifest = { core: core(), options: { memory_size: memorySize, vga_memory_size: vgaMemorySize }, machines: {} };
if (previous && JSON.stringify(previous.core) === JSON.stringify(manifest.core)) manifest.machines = previous.machines;
mkdirSync(out, { recursive: true });
let failed = false;
try {
	for (const name of selected) {
		const machine = machines[name];
		try {
			// A is the state that ships; B, booted 400 days and 7 hours earlier by its clock, tells the clock words apart
			const a = await bootAndSave(name, 0, `${name}.bin`);
			const b = await bootAndSave(name, -(400 * 86400000 + 7 * 3600000 + 13 * 60000), `${name}-b.bin`);
			const clock = intersect(a.words, b.words);
			if (machine.dayCopy != null) {
				if (clock.day1980?.length !== machine.dayWords)
					throw Error(`${name}: ${clock.day1980?.length ?? 0} day words, not ${machine.dayWords}`);
				clock.day1980 = clock.day1980.filter((_, index) => index !== machine.dayCopy);
			}
			// Linux also has the boot time in inode and process times, which move with the clock
			const count = Object.values(clock).reduce((sum, words) => sum + words.length, 0);
			if (count > 4096) throw Error(`${name}: ${count} clock words is too many to trust`);
			const bda = machine.kind === 'dos' || !!machine.bda;
			const raw = readFileSync(join(work, `${name}.bin`));
			execFileSync('zstd', [
				'-q',
				'-f',
				'-19',
				'--long=27',
				join(work, `${name}.bin`),
				'-o',
				join(out, `${name}.bin.zst`),
			]);
			const packed = readFileSync(join(out, `${name}.bin.zst`));
			const entry = {
				file: `${name}.bin.zst`,
				bytes: packed.length,
				sha256: sha256(packed),
				integrity: `sha256-${createHash('sha256').update(packed).digest('base64')}`,
				image: machine.image,
				imageSha256: fileSha(join(v86, 'images', machine.image)),
				disk: machine.disk,
				savedAt: a.savedAt,
				clock,
				bda,
			};
			writeFileSync(join(work, entry.file), packed);
			// restored 37 days, 3 hours and 21 minutes after the state was made. MS-DOS keeps a copy of
			// the day count beside the date it computed from it, and computes the date again only when
			// the clock driver's count differs from the copy: if moving every day word leaves the date
			// behind, one of them is that copy and stays as it was
			const later = 37 * 86400000 + 3 * 3600000 + 21 * 60000;
			const passes = (check) =>
				check.typed &&
				(machine.kind === 'keys' || (check.clockError != null && Math.abs(check.clockError) <= 90));
			let check = await restoreAndCheck(name, entry.file, entry, later);
			const days = clock.day1980 ?? [];
			for (let skip = 0; !passes(check) && check.typed && skip < days.length; skip++) {
				const trial = { ...entry, clock: { ...clock, day1980: days.filter((_, index) => index !== skip) } };
				check = await restoreAndCheck(name, entry.file, trial, later);
				if (passes(check)) {
					entry.clock = trial.clock;
					check.copyLeft = days[skip];
				}
			}
			const good = passes(check);
			const kinds = Object.fromEntries(Object.entries(entry.clock).map(([kind, words]) => [kind, words.length]));
			console.log(
				JSON.stringify({
					name,
					good,
					coldReady: Math.round(a.ready),
					raw: raw.length,
					zst: packed.length,
					clock: kinds,
					...check,
				})
			);
			if (!good) {
				failed = true;
				rmSync(join(out, entry.file), { force: true });
				delete manifest.machines[name];
				continue;
			}
			manifest.machines[name] = entry;
		} catch (error) {
			console.error(`${name}: ${error.message}`);
			failed = true;
			rmSync(join(out, `${name}.bin.zst`), { force: true });
			delete manifest.machines[name];
		}
	}
} finally {
	await browser.close();
	server.close();
	rmSync(work, { recursive: true, force: true });
}
// in the order of the machine table, whichever were made this time
manifest.machines = Object.fromEntries(
	Object.keys(machines)
		.filter((name) => manifest.machines[name])
		.map((name) => [name, manifest.machines[name]])
);
writeFileSync(manifestPath, JSON.stringify(manifest, null, '\t') + '\n');
if (failed) {
	console.error('Some states failed their check and were left out of states.json.');
	process.exit(1);
}
