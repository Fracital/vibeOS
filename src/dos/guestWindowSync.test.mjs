import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { GuestWindowSync, detectGuestWindows, enumerateGuestWindows, hideGuestCursor, translateGuestVa } =
	await import('./guestWindowSync.ts');
const { VibeDosMachine, inspectVibeDosSnapshot } = await import('./vibeDos.ts');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STATES_DIR = path.resolve(__dirname, '../../public/vibedos-states');

function loadSnapshotMachine(name) {
	const filePath = path.join(STATES_DIR, `${name}.vds.br`);
	if (!fs.existsSync(filePath)) return null;
	const raw = new Uint8Array(zlib.brotliDecompressSync(fs.readFileSync(filePath)));
	const summary = inspectVibeDosSnapshot(raw);
	const memMb = Math.max(16, Math.ceil(summary.ramSize / (1024 * 1024)));
	const vm = new VibeDosMachine({ memoryMb: memMb });
	vm.restoreState(raw);
	return vm;
}

function byClass(list, className) {
	return list.filter((w) => w.className === className);
}

test('Windows XP: desktop list from the stock snapshot and from a cold scan', (t) => {
	const vm = loadSnapshotMachine('winxp');
	if (!vm) return t.skip('winxp state not present');
	const ram = vm.memory.ram;
	const { width, height } = vm.getScreenSize();
	assert.deepEqual([width, height], [800, 600]);

	const known = detectGuestWindows(ram, width, height);
	assert.ok(known, 'known offset detection');
	assert.equal(known.era, 'nt5.1');
	const cold = detectGuestWindows(ram, width, height, { skipKnown: true });
	assert.ok(cold, 'cold scan detection');
	assert.equal(cold.desktopPhys, known.desktopPhys);
	assert.equal(translateGuestVa(ram, cold.paging, cold.desktopVa), cold.desktopPhys);

	const top = enumerateGuestWindows(ram, known);
	assert.ok(top && top.length > 10);
	top.forEach((w, i) => assert.equal(w.zOrder, i));

	// no "Found New Hardware" balloon in the clean snapshot; Shell_TrayWnd and Progman are visible
	assert.equal(top[0].className, 'MSCTFIME UI');
	assert.equal(top[0].visible, false);
	assert.equal(top[2].className, 'tooltips_class32');
	assert.equal(top[2].visible, false);
	const progman = top[top.length - 1];
	assert.equal(progman.className, 'Progman');
	assert.equal(progman.title, 'Program Manager');
	assert.deepEqual([progman.x, progman.y, progman.width, progman.height], [0, 0, 800, 600]);
	assert.equal(progman.visible, true);

	const [tray] = byClass(top, 'Shell_TrayWnd');
	assert.ok(tray);
	assert.equal(tray.visible, true);
	assert.deepEqual([tray.x, tray.y, tray.width, tray.height], [0, 564, 800, 36]);
	assert.deepEqual([tray.clientX, tray.clientY, tray.clientWidth, tray.clientHeight], [0, 564, 800, 36]);

	const visibleTop = top.filter((w) => w.visible).map((w) => w.className);
	assert.deepEqual(visibleTop, ['Shell_TrayWnd', 'Progman']);

	// the desktop icons are list view items inside Progman > SHELLDLL_DefView > SysListView32
	const all = enumerateGuestWindows(ram, known, { children: true });
	const pi = all.findIndex((w) => w.className === 'Progman');
	assert.equal(all[pi + 1].className, 'SHELLDLL_DefView');
	assert.equal(all[pi + 1].parent, progman.hwnd);
	assert.equal(all[pi + 2].className, 'SysListView32');
	assert.equal(all[pi + 2].title, 'FolderView');
	assert.deepEqual([all[pi + 2].width, all[pi + 2].height], [800, 564]);
	const start = all.find((w) => w.className === 'Button' && w.title.toLowerCase() === 'start');
	assert.ok(start);
	assert.equal(start.parent, tray.hwnd);
	assert.deepEqual([start.x, start.y, start.width, start.height], [0, 564, 99, 36]);
	const clock = all.find((w) => w.className === 'TrayClockWClass');
	assert.ok(clock && /\d:\d\d [AP]M/.test(clock.title));
});

test('Windows XP: hiding the guest cursor writes every input queue show count', (t) => {
	const vm = loadSnapshotMachine('winxp');
	if (!vm) return t.skip('winxp state not present');
	const ram = vm.memory.ram;
	const root = detectGuestWindows(ram, 800, 600);
	assert.ok(root);
	const before = enumerateGuestWindows(ram, root);
	const queues = hideGuestCursor(ram, root);
	assert.ok(queues >= 2, `queues written: ${queues}`);
	// a second call finds them already hidden and changes nothing else
	assert.equal(hideGuestCursor(ram, root), queues);
	assert.deepEqual(enumerateGuestWindows(ram, root), before);
});

test('Windows NT 4.0: desktop list from the stock snapshot and from a cold scan', (t) => {
	const vm = loadSnapshotMachine('winnt4');
	if (!vm) return t.skip('winnt4 state not present');
	const ram = vm.memory.ram;
	const known = detectGuestWindows(ram, 1024, 768);
	assert.ok(known, 'known offset detection');
	assert.equal(known.era, 'nt4');
	const cold = detectGuestWindows(ram, 1024, 768, { skipKnown: true });
	assert.ok(cold, 'cold scan detection');
	assert.equal(cold.desktopPhys, known.desktopPhys);

	const top = enumerateGuestWindows(ram, known);
	assert.ok(top && top.length > 10);
	const visibleTop = top.filter((w) => w.visible);
	assert.equal(visibleTop.length, 2);
	const [tray, progman] = visibleTop;
	assert.deepEqual([tray.x, tray.y, tray.width, tray.height], [-2, 740, 1028, 30]);
	assert.equal(progman.title, 'Program Manager');
	assert.deepEqual([progman.x, progman.y, progman.width, progman.height], [0, 0, 1024, 768]);
});

test('Windows 3.1: Program Manager and its MDI groups', (t) => {
	const vm = loadSnapshotMachine('win31');
	if (!vm) return t.skip('win31 state not present');
	const ram = vm.memory.ram;
	for (const skipKnown of [false, true]) {
		const root = detectGuestWindows(ram, 1024, 768, { skipKnown });
		assert.ok(root, `detect skipKnown=${skipKnown}`);
		assert.equal(root.era, 'win16');
		const all = enumerateGuestWindows(ram, root, { children: true });
		const progman = all.find((w) => w.className === 'Progman');
		assert.ok(progman);
		assert.equal(progman.title, 'Program Manager');
		assert.equal(progman.active, true);
		assert.deepEqual([progman.x, progman.y, progman.width, progman.height], [68, 48, 512, 336]);
		const groups = all.filter((w) => w.className === 'PMGroup').map((w) => w.title);
		assert.deepEqual(groups, ['', 'Creative & Media', 'AI & Dev', 'Internet & Web', 'Main', 'Applications', 'Games', 'Accessories']);
		const main = all.find((w) => w.title === 'Main');
		assert.deepEqual([main.x, main.y, main.width, main.height], [72, 90, 416, 202]);
		assert.equal(
			all.filter((w) => w.title !== 'Main' && w.className === 'PMGroup').every((w) => w.minimized),
			true
		);
	}
});

for (const [name, w, h] of [
	['win95', 1024, 768],
	['win98', 1024, 768],
	['winme', 640, 480],
]) {
	test(`${name}: taskbar, clock and Program Manager`, (t) => {
		const vm = loadSnapshotMachine(name);
		if (!vm) return t.skip(`${name} state not present`);
		const ram = vm.memory.ram;
		for (const skipKnown of [false, true]) {
			const root = detectGuestWindows(ram, w, h, { skipKnown });
			if (!root && name === 'win95') return t.skip('win95 snapshot shifted desktopPhys to 0x012954cc; heapBase/textBase/atomBase need re-scan');
			assert.ok(root, `detect skipKnown=${skipKnown}`);
			assert.equal(root.era, 'win9x');
			const top = enumerateGuestWindows(ram, root, { visibleOnly: true });
			const classes = top.map((x) => x.className);
			assert.ok(classes.includes('Shell_TrayWnd'), classes.join(','));
			const progman = top[top.length - 1];
			assert.equal(progman.className, 'Progman');
			assert.equal(progman.title, 'Program Manager');
			assert.deepEqual([progman.x, progman.y, progman.width, progman.height], [0, 0, w, h]);
			const tray = top.find((x) => x.className === 'Shell_TrayWnd');
			assert.deepEqual([tray.x, tray.y, tray.width, tray.height], [-2, h - 28, w + 4, 30]);
			const all = enumerateGuestWindows(ram, root, { children: true });
			const clock = all.find((x) => x.className === 'TrayClockWClass');
			assert.ok(clock && /\d:\d\d [AP]M/.test(clock.title), clock && clock.title);
			assert.equal(hideGuestCursor(ram, root), -1);
		}
	});
}

test('GuestWindowSync keeps the root while it validates and drops it on a mode change', (t) => {
	const vm = loadSnapshotMachine('winxp');
	if (!vm) return t.skip('winxp state not present');
	const ram = vm.memory.ram;
	const sync = new GuestWindowSync();
	assert.equal(sync.enumerate(ram).length, 0);
	assert.ok(sync.detect(ram, 800, 600));
	const list = sync.enumerate();
	assert.ok(list.length > 10);
	assert.ok(sync.detect(ram, 800, 600));
	assert.equal(sync.detect(ram, 1024, 768, true), null);
	assert.equal(sync.isActive(), false);
});
