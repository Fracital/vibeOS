import test from 'node:test';
import { checkBoolOption, handleOption, parseRemoteOptions } from './options.ts';
import { checkFilename } from './filename-input.ts';
import assert from 'node:assert/strict';
import { ImageStyle, CyclePeriod, ColorStyle } from './backdrop/types.ts';
import { XfdesktopBackdropCycler } from './backdrop/xfdesktop-backdrop-cycler.ts';
import { createGradient, loaderClosed, loaderSizePrepared, rasterizeOpaqueBackdrop } from './backdrop/xfdesktop-backdrop-renderer.ts';
import { buildPropertyPrefix, createBackdrop } from './backdrop/xfdesktop-backdrop-manager.ts';
import { buildGridParams, gridGeometryForMetrics, Gravity, XfdesktopIconView, planIconDrop } from './icon-view.ts';
import { XfdesktopFileIconModelFilter } from './file-icons/xfdesktop-file-icon-model-filter.ts';

test('backdrop prefix respects single workspace and first monitor spanning', () => {
	const values = new Map([
		['/backdrop/single-workspace-mode', true],
		['/backdrop/single-workspace-number', 2],
		['/backdrop/screen0/monitorBroadway-0/workspace2/image-style', ImageStyle.SpanningScreens],
	]);
	const channel = { getCached: (path, fallback) => values.get(path) ?? fallback };
	assert.deepEqual(buildPropertyPrefix(channel, 0, 'other', 'Broadway-0', 4), {
		prefix: '/backdrop/screen0/monitorBroadway-0/workspace2',
		isSpanning: true,
	});
	assert.deepEqual(createBackdrop(channel, '/missing'), {
		colorStyle: ColorStyle.Transparent, color1: [1, 1, 1, 1], color2: [1, 1, 1, 1],
		imageStyle: ImageStyle.Zoomed, imageFilename: null,
	});
});

test('image modes use upstream geometry, including integer cropping and tiling origin', () => {
	assert.equal(loaderClosed(ImageStyle.None, 200, 100, 100, 100), null);
	assert.deepEqual(loaderClosed(ImageStyle.Centered, 200, 100, 100, 100), { x: -50, y: 0, width: 200, height: 100, repeat: false });
	assert.deepEqual(loaderClosed(ImageStyle.Tiled, 20, 30, 100, 100), { x: 0, y: 0, width: 20, height: 30, repeat: true });
	assert.deepEqual(loaderClosed(ImageStyle.Stretched, 200, 100, 100, 100), { x: 0, y: 0, width: 100, height: 100, repeat: false });
	assert.deepEqual(loaderClosed(ImageStyle.Scaled, 200, 100, 100, 100), { x: 0, y: 25, width: 100, height: 50, repeat: false });
	assert.deepEqual(loaderClosed(ImageStyle.Zoomed, 200, 100, 100, 100), { x: -50, y: 0, width: 200, height: 100, repeat: false });
	assert.deepEqual(loaderSizePrepared(ImageStyle.SpanningScreens, 100, 200, 100, 100), [100, 200]);
});

function cycler() {
	const c = new XfdesktopBackdropCycler();
	c.setImageFilename('/wall/1.png');
	c.setEnabled(true);
	c.loadImageFiles(['/wall/10.png', '/wall/2.png', '/wall/1.png']);
	return c;
}

test('sequential cycling wraps in numeric filename order and drops deleted images', () => {
	const c = cycler();
	assert.equal(c.doCycle(), '/wall/2.png');
	assert.equal(c.doCycle(), '/wall/10.png');
	c.fileDeleted('/wall/1.png');
	assert.equal(c.doCycle(), '/wall/2.png');
	c.fileCreated('/wall/3.png', true);
	c.fileCreated('/wall/not-image', false);
	assert.equal(c.doCycle(), '/wall/3.png');
	c.setImageFilename('/other/a.png');
	assert.equal(c.doCycle(), null);
});

test('random cycling exhausts pool before repeating and can return to sorted order', () => {
	const c = cycler();
	c.setRandomOrder(true);
	const selected = [c.doCycle(undefined, () => 0), c.doCycle(undefined, () => 0), c.doCycle(undefined, () => 0)];
	assert.equal(new Set(selected).size, 3);
	assert.ok(c.doCycle(undefined, () => 0));
	c.setRandomOrder(false);
	assert.equal(c.chooseNext(), '/wall/1.png');
});

test('chronological and timer modes follow local wall clock', () => {
	const c = cycler();
	const now = new Date(2026, 10, 25, 17, 30, 15);
	c.setPeriod(CyclePeriod.Chronological);
	assert.equal(c.doCycle(now), '/wall/10.png');
	assert.equal(c.setTimer(10, now), 1);
	assert.equal(c.timerIntervalAfterCycle(now), 1785);
	c.setPeriod(CyclePeriod.Daily);
	assert.equal(c.setTimer(10, now), 23385);
	c.setPeriod(CyclePeriod.Startup);
	assert.equal(c.timerIntervalAfterCycle(now), 0);
	c.setPeriod(CyclePeriod.Hours);
	assert.equal(c.setTimer(70000), 65535 * 3600);
	c.setImageStyle(ImageStyle.None);
	assert.equal(c.setTimer(10), 0);
});

test('grid preserves positions and assigns collisions to next free column-major slot', () => {
	const grid = buildGridParams(216, 316, 100);
	assert.deepEqual(grid, { nrows: 3, ncols: 2, xspacing: 0, yspacing: 0, xmargin: 8, ymargin: 8, slotSize: 100 });
	const view = new XfdesktopIconView(grid);
	const items = [{ id: 'a', row: 1, col: 0, placed: false }, { id: 'b', row: 1, col: 0, placed: false }, { id: 'c', row: -1, col: -1, placed: false }];
	view.placeItems(items);
	assert.deepEqual(items.map(({ row, col }) => [row, col]), [[1, 0], [0, 0], [2, 0]]);
	assert.deepEqual(view.slotCoordsToWidgetCoords(1, 1), { x: 108, y: 108 });
	assert.deepEqual(view.widgetCoordsToSlotCoords(108, 108), { row: 1, col: 1 });
	view.clearGridLayout();
	assert.equal(items[0].placed, false);
	assert.equal(buildGridParams(10, 10, 100), null);
});

test('grid resize preserves placed items on spacing change and restores model positions after a dimension change', () => {
	const view = new XfdesktopIconView(buildGridParams(316, 216, 100));
	const a = {id:'a', row:1, col:2, placed:false};
	const b = {id:'b', row:0, col:0, placed:false};
	const c = {id:'c', row:1, col:1, placed:false};
	const items = [a,b,c];
	view.placeItems(items);
	const events = [];
	const hooks = {
		invalidateAll: () => events.push('invalidate'),
		startGridResize: (rows, cols) => { assert.equal(a.placed, true); events.push(['start',rows,cols]); },
		endGridResize: () => { assert.equal(a.placed, false); assert.equal(view.grid.ncols, 2); events.push('end'); },
		resizeEvent: () => events.push('resize'),
	};
	assert.equal(view.sizeGrid(326, 226, 100, items, hooks), true);
	assert.deepEqual(events, ['invalidate','resize']);
	assert.equal(view.itemInGridSlot(1,2), a);
	events.length = 0;
	assert.equal(view.sizeGrid(216,216,100,items,hooks,item => item===a ? {row:0,col:1} : null), true);
	assert.deepEqual(events, ['invalidate',['start',2,2],'end','resize']);
	assert.deepEqual([a.row,a.col,b.row,b.col,c.row,c.col], [0,1,0,0,1,1]);
	assert.equal(view.itemInGridSlot(0,1), a);
	events.length = 0;
	assert.equal(view.sizeGrid(10,10,100,items,hooks), false);
	assert.deepEqual(events, []);
	assert.equal(view.itemInGridSlot(0,1), a);
});

test('slot rectangle shifts match fractional upstream slot arithmetic and reject invalid slots', () => {
	const view = new XfdesktopIconView(buildGridParams(400,400,103.2));
	const rect = {x:6,y:54,width:48,height:20};
	assert.deepEqual(view.shiftToSlotArea({row:2,col:2},rect),
		{x:Math.trunc(view.grid.xmargin+2*103.2+2*view.grid.xspacing+6),
			y:Math.trunc(view.grid.ymargin+2*103.2+2*view.grid.yspacing+54),width:48,height:20});
	assert.equal(view.shiftToSlotArea({row:-1,col:0},rect),null);
	assert.equal(view.shiftToSlotArea({row:3,col:0},rect),null);
});

test('every gravity visits all slots exactly once', () => {
	const grid = buildGridParams(216, 316, 100);
	for (let gravity = 0; gravity < 8; gravity++) {
		const view = new XfdesktopIconView(grid, gravity);
		let slot = view.nextPos(-1, -1);
		const seen = new Set();
		assert.equal(slot.row, gravity & Gravity.Bottom ? 2 : 0);
		assert.equal(slot.col, gravity & Gravity.Right ? 1 : 0);
		while (slot) {
			seen.add(slot.row + ':' + slot.col);
			slot = view.nextPos(slot.row, slot.col);
		}
		assert.equal(seen.size, 6);
	}
});

test('file filter respects primary monitor, assigned monitor and hidden settings', () => {
	const filter = new XfdesktopFileIconModelFilter('primary', true, (id) => id === 'remote' ? 'other' : undefined);
	assert.equal(filter.visible({ id: 'remote', kind: 'regular', hidden: false }), false);
	assert.equal(filter.visible({ id: 'local', kind: 'regular', hidden: true }), false);
	filter.showHiddenFiles = true;
	assert.equal(filter.visible({ id: 'local', kind: 'regular', hidden: true }), true);
	filter.showSpecialTrash = false;
	assert.equal(filter.visible({ id: 'trash', kind: 'special', iconType: 'trash' }), false);
	assert.equal(filter.visible(null), false);
});

import { XfdesktopIconPositionConfigs, PositionLevel, newPositionConfig, setIconPosition } from './icon-positions.ts';

test('position configs prioritize assigned higher levels and remove duplicate positions', () => {
	let saves = 0;
	const configs = new XfdesktopIconPositionConfigs(() => saves++);
	const primary = newPositionConfig(PositionLevel.Primary);
	const secondary = newPositionConfig(PositionLevel.Secondary);
	const a = { id: 'a', displayName: 'A', geometry: { x: 0, y: 0, width: 100, height: 100 } };
	const b = { id: 'b', displayName: 'B', geometry: { x: 100, y: 0, width: 100, height: 100 } };
	configs.assignMonitor(primary, a);
	configs.assignMonitor(secondary, b);
	setIconPosition(primary, 'file', 1, 2);
	setIconPosition(secondary, 'file', 2, 3);
	assert.deepEqual(configs.lookup('file'), { monitor: b, row: 2, col: 3 });
	configs.setIconPosition(primary, 'file', 4, 5, 123456789012345n);
	assert.equal(secondary.iconPositions.has('file'), false);
	assert.equal(primary.iconPositions.get('file').lastSeen, 123456789012345n);
	assert.deepEqual(configs.lookup('file'), { monitor: a, row: 4, col: 5 });
	configs.unassignMonitor(a);
	assert.equal(configs.lookup('file'), null);
	configs.removeIconFromAll('file');
	assert.equal(primary.iconPositions.has('file'), false);
	assert.equal(saves, 4);
});

test('position configs match monitor ID, then unique size, then exact geometry', () => {
	const configs = new XfdesktopIconPositionConfigs(() => {});
	const a = newPositionConfig(PositionLevel.Primary);
	const b = newPositionConfig(PositionLevel.Secondary);
	const first = { id: 'a', displayName: 'A', geometry: { x: 0, y: 0, width: 100, height: 100 } };
	const second = { id: 'b', displayName: 'B', geometry: { x: 100, y: 0, width: 100, height: 100 } };
	a.monitors.set(first.id, first);
	b.monitors.set(second.id, second);
	configs.load([a, b]);
	assert.deepEqual(configs.addMonitor({ ...first, geometry: second.geometry }, PositionLevel.Secondary), { config: a, candidates: [] });
	const exact = { ...second, id: 'changed' };
	assert.deepEqual(configs.addMonitor(exact, PositionLevel.Secondary), { config: b, candidates: [] });
	configs.load([a, b]);
	const ambiguous = { id: 'new', displayName: 'New', geometry: { x: 200, y: 0, width: 100, height: 100 } };
	assert.deepEqual(configs.addMonitor(ambiguous, PositionLevel.Primary), { config: null, candidates: [a, b] });
});

import { XfdesktopFileUtils, ContentTypeHierarchy, FileOperationError, createFileFromTemplate, createFolder, desktopItemEditorArguments, launchDesktopItemEditor, captureDesktopItemEditor, buildTransferFileLists, fileIsExecutable, fileListFromString, fileListToString, fileIconListToFileList, fileUri, localFilePath, fileListToUriArray, isDesktopFile, newEmptyFileName, nextNewFileName } from './file-utils.ts';

test('file names, MIME checks and transfer lists preserve upstream behavior', async () => {
	assert.equal(isDesktopFile({ name: 'a.desktop', mimeType: 'application/x-desktop' }), true);
	assert.equal(isDesktopFile({ name: 'a.directory', mimeType: 'application/x-desktop' }), false);
	assert.equal(fileIsExecutable({ name: 'a.sh', executable: true, mimeType: 'application/x-shellscript' }, (type, parent) => type === parent), true);
	assert.equal(fileIsExecutable({ name: 'a.txt', executable: true, mimeType: 'text/plain' }, (type, parent) => type === parent), false);
	assert.equal(await nextNewFileName('/d/a.tar.gz', async (file) => ['/d/a.tar.gz', '/d/a.tar 1.gz'].includes(file)), '/d/a.tar 2.gz');
	assert.equal(await nextNewFileName('/d/.hidden', async (file) => file === '/d/.hidden'), '/d/.hidden 1');
	assert.deepEqual(fileListToUriArray(['/Desktop/a b#?.txt', 'trash:///']), ['file:///Desktop/a%20b%23%3F.txt', 'trash:///']);
	assert.deepEqual(fileListFromString('# comment\r\nfile:///a\r\n\r\nfile:///b'), ['/a', '/b']);
	assert.deepEqual(buildTransferFileLists('copy', ['/d/a', null, '/d/b'], '/target'), { sourceFiles: ['/d/a', '/d/b'], destFiles: ['/target/a', '/target/b'] });
	assert.deepEqual(buildTransferFileLists('move', ['/d/a', '/d/b'], '/target'), { sourceFiles: ['/d/a', '/d/b'], destFiles: ['/target'] });
	assert.equal(await newEmptyFileName('/d', async file => file === '/d/New Empty File'), '/d/New Empty File 1');
	assert.deepEqual(buildTransferFileLists('copy', ['file:///d/a%20b', 'trash:///x%20y', null], '/target'), {
		sourceFiles: ['file:///d/a%20b', 'trash:///x%20y'], destFiles: ['/target/a b', '/target/x y'],
	});
});

test('guest MIME alias and subclass graph matches executable check including transitive parents', async () => {
	const reads = [];
	const hierarchy = await ContentTypeHierarchy.load(async path => {
		reads.push(path);
		const text = path.endsWith('/aliases') ? 'application/x-alias application/x-child\n' :
			'application/x-child application/x-mid\napplication/x-mid application/x-executable\napplication/x-cycle application/x-cycle\n';
		return new TextEncoder().encode(text);
	});
	assert.deepEqual(reads.sort(), ['/usr/share/mime/aliases', '/usr/share/mime/subclasses']);
	assert.equal(hierarchy.isA('application/x-alias', 'application/x-executable'), true);
	assert.equal(hierarchy.isA('application/x-cycle', 'application/x-executable'), false);
	assert.equal(fileIsExecutable({name:'script', mimeType:'application/x-alias', executable:true}, (a,b) => hierarchy.isA(a,b)), true);
	assert.equal(fileIsExecutable({name:'script', mimeType:'application/x-alias', executable:false}, (a,b) => hierarchy.isA(a,b)), false);
	assert.equal(isDesktopFile({name:'x.directory',mimeType:'application/x-desktop'}), false);
});

test('file manager calls match upstream XML and fall back only for open folders', async () => {
	const calls = [];
	const opens = [];
	const bus = { call: async (...args) => { calls.push(args); if (args[3] === 'ShowFolders') throw new Error('service unavailable'); return []; } };
	const utils = new XfdesktopFileUtils(bus, { spawn: async argv => opens.push(argv) }, '');
	await utils.init(); calls.length = 0;
	await utils.openFolders(['/Desktop'], 42);
	assert.deepEqual(calls[0], ['org.freedesktop.FileManager1', '/org/freedesktop/FileManager1', 'org.freedesktop.FileManager1', 'ShowFolders', 'ass', [['file:///Desktop'], '_TIME42']]);
	assert.deepEqual(opens, [['xfce-open', '--launch', 'FileManager', 'file:///Desktop']]);
	await utils.renameFile('/Desktop/a', 42);
	await utils.unlinkFiles(['/Desktop/a'], 42);
	await utils.trashFiles(['/Desktop/a'], 42);
	await utils.emptyTrash(42);
	await utils.launch('/Desktop/a', 42);
	await utils.transferFiles('move', ['/Desktop/a'], ['/target'], 42);
	await utils.transferFiles('copy', ['/Desktop/a'], ['/target/a'], 42);
	await utils.transferFiles('link', ['/Desktop/a'], ['/target'], 42);
	assert.deepEqual(calls.slice(1).map(([dest, path, iface, method, sig, args]) => [iface, method, sig, args]), [
		['org.xfce.FileManager', 'RenameFile', 'sss', ['file:///Desktop/a', '', '_TIME42']],
		['org.xfce.FileManager', 'UnlinkFiles', 'sasss', ['', ['file:///Desktop/a'], '', '_TIME42']],
		['org.xfce.Trash', 'MoveToTrash', 'asss', [['file:///Desktop/a'], '', '_TIME42']],
		['org.xfce.Trash', 'EmptyTrash', 'ss', ['', '_TIME42']],
		['org.xfce.FileManager', 'LaunchFiles', 'sasss', ['/Desktop', ['file:///Desktop/a'], '', '_TIME42']],
		['org.xfce.FileManager', 'MoveInto', 'sassss', ['', ['file:///Desktop/a'], 'file:///target', '', '_TIME42']],
		['org.xfce.FileManager', 'CopyTo', 'sasasss', ['', ['file:///Desktop/a'], ['file:///target/a'], '', '_TIME42']],
		['org.xfce.FileManager', 'LinkInto', 'sassss', ['', ['file:///Desktop/a'], 'file:///target', '', '_TIME42']],
	]);
});

test('file operation errors preserve upstream text and the disabled ThunarX branch', async () => {
	const calls = [];
	let failure = new Error('Permission denied');
	const bus = { call: async (...args) => { if (args[3] === 'GetNameOwner') return [':1.9']; if (args[3] === 'GetAll') return [[]]; calls.push(args); throw failure; } };
	const utils = new XfdesktopFileUtils(bus, { spawn: async () => { throw new Error('fallback failed'); } }, '');
	await utils.init();
	await assert.rejects(utils.renameFile('/Desktop/a', 1), error => error instanceof FileOperationError && error.title === 'Error'
		&& error.primary === 'The requested operation could not be completed' && error.secondary === 'Permission denied');
	failure = new Error('D-Bus call timed out: RenameFile');
	await utils.renameFile('/Desktop/a', 1);
	failure = Object.assign(new Error('No reply'), { name: 'org.freedesktop.DBus.Error.NoReply' });
	await assert.rejects(utils.renameFile('/Desktop/a', 1), FileOperationError);
	await assert.rejects(utils.openFolders(['/Desktop'], 1), error => error.title === 'Launch Error'
		&& error.primary === 'The folder could not be opened' && error.secondary === 'No reply');
	const count = calls.length;
	await assert.rejects(utils.bulkRename(), error => error.title === 'Rename Error'
		&& error.primary === 'The files could not be renamed' && error.secondary.includes('supplied by Thunar'));
	assert.equal(calls.length, count);
});

test('file-manager proxies activate the actual bus names and retain missing-owner proxies', async () => {
	const calls = [];
	const bus = { call: async (...args) => {
		calls.push(args);
		if (args[3] === 'GetNameOwner') throw Object.assign(Error('No owner'), { name: 'org.freedesktop.DBus.Error.NameHasNoOwner' });
		if (args[3] === 'StartServiceByName') throw Object.assign(Error('No service'), { name: 'org.freedesktop.DBus.Error.ServiceUnknown' });
		return [];
	} };
	const utils = new XfdesktopFileUtils(bus, { spawn: async () => 1 }, 'Broadway');
	await utils.init();
	assert.deepEqual(calls.filter(call => call[3] === 'StartServiceByName').map(call => call[5]), [
		['org.xfce.FileManager', 0], ['org.xfce.FileManager', 0], ['org.freedesktop.FileManager1', 0],
	]);
	assert.equal(utils.peekProxy('org.xfce.Trash'), true);
	await utils.init();
	await utils.renameFile('/Desktop/file', 42);
	assert.equal(calls.at(-1)[3], 'RenameFile');
	utils.cleanup();
	assert.equal(utils.peekProxy('org.xfce.FileManager'), true);
	utils.cleanup();
	assert.equal(utils.peekProxy('org.xfce.FileManager'), false);
	await assert.rejects(utils.renameFile('/Desktop/file', 42), e => e.title === 'Rename Error' && e.secondary.includes('requires a file manager service'));
});

test('file-manager absent proxy branches preserve operation-specific errors and fallback routing', async () => {
	const calls = [], opens = [];
	const bus = { call: async (...args) => {
		calls.push(args);
		if (args[3] === 'GetNameOwner') {
			if (args[5][0] === 'org.xfce.FileManager') throw Error('Disconnected');
			return [':1.21'];
		}
		return [];
	} };
	const utils = new XfdesktopFileUtils(bus, { spawn: async argv => opens.push(argv) }, 'Broadway');
	await utils.init();
	await assert.rejects(utils.trashFiles(['/Desktop/a'], 1), e => e.title === 'Trash Error' && e.secondary.includes('requires a trash service'));
	await utils.showPropertiesDialog(['/Desktop/a'], 1);
	assert.equal(calls.at(-1)[3], 'ShowItemProperties');
	utils.cleanup();
	await utils.openFolders(['/Desktop/a'], 1);
	assert.deepEqual(opens, [['xfce-open', '--launch', 'FileManager', 'file:///Desktop/a']]);
	await assert.rejects(utils.showPropertiesDialog(['/Desktop/a'], 1), e => e.title === 'File Properties Error');
});

test('captured desktop-item editor reads EOF, trims only trailing LF and handles cancellation', async () => {
	const argv = desktopItemEditorArguments('/Desktop', 'Application');
	const controller = new AbortController();
	const capture = async (stdout, status = 0) => captureDesktopItemEditor({
		spawnCapture: async (args, opts) => {
			assert.deepEqual(args, argv); assert.equal(opts.signal, controller.signal);
			return { stdout: new TextEncoder().encode(stdout), stderr: new Uint8Array(), status };
		}
	}, argv, controller.signal);
	assert.equal(await capture('file:///Desktop/Saved.desktop\n\n', 7), 'file:///Desktop/Saved.desktop');
	assert.equal(await capture('\n'), undefined);
	assert.equal(await capture('file:///Desktop/A%20.desktop\r\n'), 'file:///Desktop/A%20.desktop\r');
	assert.equal(await captureDesktopItemEditor({spawnCapture:async()=>{throw Object.assign(Error('cancelled'),{name:'AbortError'});}},argv), undefined);
	await assert.rejects(captureDesktopItemEditor({spawnCapture:async()=>{throw Error('missing');}},argv), e=>e.title==='Launch Error'&&e.secondary==='missing');
	controller.abort();
	assert.equal(await capture('file:///Desktop/Saved.desktop'), undefined);
});

test('file-operation wait cursor wraps dispatch and clears before reply', async () => {
	const events = [];
	let reply;
	const bus = { call: async (...args) => {
		if (args[3] === 'GetNameOwner') return [':1.9'];
		if (args[3] === 'GetAll') return [[]];
		events.push(['dispatch', args[3]]);
		await new Promise(resolve => { reply = resolve; });
		return [];
	} };
	const utils = new XfdesktopFileUtils(bus, { spawn: async () => 1 }, 'Broadway', (monitorId, busy) => events.push([monitorId, busy]));
	await utils.init();
	const pending = utils.renameFile('/Desktop/a', 42, 'monitor-2');
	assert.deepEqual(events, [['monitor-2', true], ['dispatch', 'RenameFile'], ['monitor-2', false]]);
	reply();
	await pending;
});

test('desktop item editor uses upstream argument order and launch error', async () => {
	const argv = desktopItemEditorArguments('/Desktop', 'Link', 'A B', 'https://example.org/?x=y');
	assert.deepEqual(argv, ['xfce-desktop-item-edit', '--create-new', '--type', 'Link', '--name', 'A B', '--url', 'https://example.org/?x=y', '--print-saved-uri', 'file:///Desktop']);
	assert.deepEqual(desktopItemEditorArguments('/Desktop', 'Application', undefined, 'xterm', ':0'),
		['xfce-desktop-item-edit', '--display', ':0', '--create-new', '--type', 'Application', '--command', 'xterm', '--print-saved-uri', 'file:///Desktop']);
	assert.equal(await launchDesktopItemEditor({ spawn: async args => { assert.deepEqual(args, argv); return 123; } }, argv), 123);
	await assert.rejects(launchDesktopItemEditor({ spawn: async () => { throw Error('No such file'); } }, argv),
		e => e.title === 'Launch Error' && e.primary.includes('xfce-desktop-item-edit') && e.secondary === 'No such file');
});

test('file creation callbacks preserve distinct folder and template errors', async () => {
	const calls = [];
	const fs = {
		copyNoReplace: async (...args) => calls.push(['copy', ...args]),
		createExclusive: async (...args) => calls.push(['writeFile', ...args]),
		mkdirExclusive: async (...args) => calls.push(['mkdir', ...args]),
	};
	await createFileFromTemplate(fs, '/Desktop/letter.txt', '/Templates/letter.txt');
	await createFileFromTemplate(fs, '/Desktop/empty');
	await createFolder(fs, '/Desktop/folder');
	assert.deepEqual(calls, [['copy', '/Templates/letter.txt', '/Desktop/letter.txt'],
		['writeFile', '/Desktop/empty', new Uint8Array()], ['mkdir', '/Desktop/folder']]);
	const fail = async () => { throw Error('Permission denied'); };
	await assert.rejects(createFileFromTemplate({ ...fs, copyNoReplace: fail }, '/Desktop/letter.txt', '/Templates/letter.txt'),
		error => error.title === 'Create File Error' && error.primary === 'Could not create a new file'
			&& error.secondary === 'Unable to create new file "/Desktop/letter.txt" from template file "letter.txt": Permission denied');
	await assert.rejects(createFolder({ mkdirExclusive: fail }, '/Desktop/folder'),
		error => error.primary === 'Could not create a new folder' && error.secondary === 'Unable to create new folder "folder": Permission denied');
});

test('file creation never falls back to overwrite-capable legacy filesystem methods', async () => {
	const legacy = {copy:async()=>assert.fail('unsafe copy'),writeFile:async()=>assert.fail('unsafe write'),mkdir:async()=>assert.fail('unsafe mkdir')};
	await assert.rejects(createFileFromTemplate(legacy,'/Desktop/dest','/Templates/src'), error=>error.secondary.includes('exclusive copy'));
	await assert.rejects(createFileFromTemplate(legacy,'/Desktop/dest'), error=>error.secondary.includes('exclusive create'));
	await assert.rejects(createFolder(legacy,'/Desktop/dir'), error=>error.secondary.includes('exclusive mkdir'));
});

// Model the exclusive capability contract, including an intervening create
// after the name dialog has already picked its destination.
function exclusiveCreationFixture() {
	const calls = [];
	const files = new Map([['/Templates/letter.txt', new Uint8Array([7, 8])]]);
	const exclusive = (path, data) => {
		if (files.has(path)) throw Object.assign(Error('File exists'), {code:'EEXIST'});
		files.set(path, data);
	};
	const fs = {
		copyNoReplace: async (from, to) => { calls.push(['copyNoReplace', from, to]); exclusive(to, files.get(from).slice()); },
		createExclusive: async (path, bytes) => { calls.push(['createExclusive', path, bytes]); exclusive(path, bytes); },
		mkdirExclusive: async path => { calls.push(['mkdirExclusive', path]); exclusive(path, 'directory'); },
		copy: async () => { assert.fail('overwriting copy must not run'); },
		writeFile: async () => { assert.fail('overwriting write must not run'); },
		mkdir: async () => { assert.fail('nonexclusive mkdir must not run'); },
	};
	return {fs, files, calls};
}

test('template creation uses no-replace copy and preserves an existing destination', async () => {
	const {fs, files, calls} = exclusiveCreationFixture();
	const dest = '/Desktop/letter.txt', source = '/Templates/letter.txt';
	await createFileFromTemplate(fs, dest, source);
	assert.deepEqual(calls, [['copyNoReplace', source, dest]]);
	assert.deepEqual(files.get(dest), new Uint8Array([7, 8]));
	files.set(dest, new Uint8Array([42]));
	await assert.rejects(createFileFromTemplate(fs, dest, source),
		error => error.title === 'Create File Error' && error.primary === 'Could not create a new file'
			&& error.secondary === 'Unable to create new file "/Desktop/letter.txt" from template file "letter.txt": File exists');
	assert.deepEqual(files.get(dest), new Uint8Array([42]));
	await assert.rejects(createFileFromTemplate({...fs, copyNoReplace: undefined}, dest, source), /Guest exclusive copy is unavailable/);
});

test('empty file creation is exclusive and preserves an intervening file', async () => {
	const {fs, files, calls} = exclusiveCreationFixture();
	const dest = '/Desktop/empty';
	await createFileFromTemplate(fs, dest);
	assert.deepEqual(calls, [['createExclusive', dest, new Uint8Array()]]);
	assert.deepEqual(files.get(dest), new Uint8Array());
	files.set(dest, new Uint8Array([42]));
	await assert.rejects(createFileFromTemplate(fs, dest),
		error => error.title === 'Create File Error' && error.primary === 'Could not create a new file'
			&& error.secondary === 'Unable to create new file "/Desktop/empty" from template file "empty": File exists');
	assert.deepEqual(files.get(dest), new Uint8Array([42]));
	await assert.rejects(createFileFromTemplate({...fs, createExclusive: undefined}, dest), /Guest exclusive create is unavailable/);
});

test('folder creation uses exclusive mkdir and reports an existing destination', async () => {
	const {fs, files, calls} = exclusiveCreationFixture();
	const dest = '/Desktop/folder';
	await createFolder(fs, dest);
	assert.deepEqual(calls, [['mkdirExclusive', dest]]);
	assert.equal(files.get(dest), 'directory');
	await assert.rejects(createFolder(fs, dest),
		error => error.title === 'Create File Error' && error.primary === 'Could not create a new folder'
			&& error.secondary === 'Unable to create new folder "folder": File exists');
	assert.equal(files.get(dest), 'directory');
	await assert.rejects(createFolder({...fs, mkdirExclusive: undefined}, dest), /Guest exclusive mkdir is unavailable/);
});

test('explicit execute cwd uses URI and its completion reports launch errors including timeouts', async () => {
	const calls = [];
	const bus = { call: async (...args) => { if (args[3] === 'GetNameOwner') return [':1.9']; if (args[3] === 'GetAll') return [[]]; calls.push(args); throw Error('D-Bus call timed out: Execute'); } };
	const utils = new XfdesktopFileUtils(bus, { spawn: async () => 1 }, '');
	await utils.init();
	await assert.rejects(utils.execute('/Desktop/test file', '/Desktop', ['/tmp/input'], 7), error => error.title === 'Launch Error'
		&& error.primary === 'Failed to run "test%20file"' && error.secondary === 'D-Bus call timed out: Execute');
	assert.deepEqual(calls[0], ['org.xfce.FileManager', '/org/xfce/FileManager', 'org.xfce.FileManager', 'Execute', 'ssasss',
		['file:///Desktop', 'file:///Desktop/test%20file', ['file:///tmp/input'], '', '_TIME7']]);
	await assert.rejects(utils.transferFiles('copy', ['/Desktop/test'], ['/tmp/test'], 8), error => error.title === 'Transfer Error'
		&& error.primary === 'The file transfer could not be performed' && error.secondary === 'D-Bus call timed out: Execute');
});

import { BackdropRuntime } from './backdrop/runtime.ts';
import { renderBackdrop } from './backdrop/view.ts';

test('opaque wallpaper placement crops, tiles and scales through shared pixops', () => {
	const source = { width: 3, height: 1, hasAlpha: false, data: Uint8Array.of(10,20,30,255,40,50,60,255,70,80,90,255) };
	assert.deepEqual([...rasterizeOpaqueBackdrop(source, ImageStyle.Centered, 1, 1)], [40,50,60,255]);
	assert.deepEqual([...rasterizeOpaqueBackdrop(source, ImageStyle.Tiled, 4, 1)], [...source.data,10,20,30,255]);
	const centered = rasterizeOpaqueBackdrop(source, ImageStyle.Centered, 5, 1);
	assert.deepEqual([...centered], [0,0,0,0,...source.data,0,0,0,0]);
	assert.deepEqual([...rasterizeOpaqueBackdrop(source, ImageStyle.Stretched, 3, 2)], [...source.data,...source.data]);
	assert.equal(rasterizeOpaqueBackdrop({...source,hasAlpha:true,data:Uint8Array.of(10,20,30,100,40,50,60,255,70,80,90,255)},ImageStyle.Zoomed,1,1),null);
});

test('real guest opaque wallpaper crop matches GdkPixbuf at both backing sizes', {skip: !process.env.XFDESKTOP_WALLPAPER_ORACLE}, async () => {
	const {readFile} = await import('node:fs/promises');
	const {createHash} = await import('node:crypto');
	const {decodePixbufPng} = await import('../../vgtk/theme/pixbufPaint.js');
	const bytes = await readFile(process.env.XFDESKTOP_WALLPAPER_ORACLE);
	assert.equal(createHash('sha256').update(bytes).digest('hex'),'297ff1bc5ccc5fd028bdb5933e2e30e0250e606ba6e1ad66c6a62e00cfa1f4cd');
	const source = await decodePixbufPng(bytes,{allowProfile:true,maxPixels:64*1024*1024});
	const expected = ['c0537ccf6e1d0b685926119a61f18fb3085882a60a1f7c0d4845c7f445cb47dc','288a11dbd5e1dcaf9c71daeb5ad92c11463c7b45d5ddfdeb6f95219d000ec40e'];
	for (const scale of [1,2]) {
		const pixels = rasterizeOpaqueBackdrop(source,ImageStyle.Zoomed,1280*scale,800*scale);
		assert.equal(createHash('sha256').update(pixels).digest('hex'),expected[scale-1]);
	}
});

test('backdrop runtime watches wallpaper and releases replaced URL after view acknowledgement', async () => {
	const prefix = '/backdrop/screen0/monitorBroadway-0/workspace0';
	const properties = new Map([[prefix + '/last-image', '/wall/a.png'], [prefix + '/image-style', ImageStyle.Zoomed]]);
	const frames = [], released = [], errors = [];
	let onChange, watch, disconnected = false, unwatched = false, nextLease = 0;
	const channel = {
		prefetch: async () => {},
		getCached: (path, fallback) => properties.get(path) ?? fallback,
		connect: (signal, cb) => { onChange = cb; return 1; },
		disconnect: () => { disconnected = true; },
		setProperty: async (path, value) => { properties.set(path, value); onChange(channel, path, value); },
	};
	const fs = {
		watch: (path, cb) => { assert.equal(path, '/wall'); watch = cb; return () => { unwatched = true; }; },
		openUrl: async path => ({ url: 'blob:' + path + '/' + ++nextLease, releaseId: String(nextLease) }),
		releaseUrl: id => released.push(id),
	};
	const runtime = new BackdropRuntime(channel, fs, prefix, frame => frames.push(frame), error => errors.push(error));
	await runtime.start();
	assert.equal(frames[0].imageFilename, '/wall/a.png');
	watch();
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(frames.length, 2);
	assert.deepEqual(released, []);
	runtime.acknowledge(frames[1].revision);
	assert.deepEqual(released, ['1']);
	const element = { style: {}, dataset: {} };
	await renderBackdrop(element, frames[1], 1280, 800, 1);
	assert.equal(element.style.backgroundSize, 'cover, 100% 100%');
	assert.match(element.style.backgroundImage, /blob:/);
	await channel.setProperty(prefix + '/image-style', ImageStyle.None);
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(frames.at(-1).url, '');
	runtime.acknowledge(frames.at(-1).revision);
	runtime.dispose();
	assert.ok(disconnected && unwatched);
	assert.deepEqual(released, ['1', '2']);
	assert.deepEqual(errors, []);
});

import { XfdesktopFileIconModel, FileIconColumn } from './file-icons/xfdesktop-file-icon-model.ts';
import { XfdesktopWindowIconModel, WindowIconColumn } from './xfdesktop-window-icon-model.ts';
import { XfdesktopWindowIconManager } from './xfdesktop-window-icon-manager.ts';

test('desktop file enumeration resolves icons, monitors new files and retires thumbnails', async () => {
	let names = ['folder', 'picture.png'], onWatch, changed = 0;
	const releases = [];
	const model = new XfdesktopFileIconModel({
		env: {},
		bus: { call: async () => [true] },
		fs: {
			readDir: async () => names,
			stat: async path => ({ directory: path.endsWith('folder'), mimeType: path.endsWith('.png') ? 'image/png' : 'inode/directory', size: 5, mtime: 0 }),
			watch: (path, callback) => { onWatch = callback; return () => { onWatch = undefined; }; },
		},
		icons: { lookup: async name => ({ url: 'icon:' + name }) },
		thumbnails: { lookup: async path => ({ url: 'thumb:' + path, releaseId: path }), release: id => releases.push(id) },
	}, '/home/dev/Desktop', '/home/dev', () => changed++, error => { throw error; });
	await model.start();
	assert.deepEqual(model.getIcons().map(icon => icon.label), ['Home', 'File System', 'Trash', 'folder', 'picture.png']);
	assert.deepEqual(model.getIcons(true).map(icon => icon.label), ['File System', 'Home', 'Trash', 'folder', 'picture.png']);
	assert.equal(model.getIcon('trash:///').iconName, 'user-trash-full');
	assert.match(model.getIcon('/home/dev/Desktop/picture.png').url, /^thumb:/);
	names = ['folder', 'new.png'];
	onWatch();
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(changed, 2);
	assert.equal(model.getIcon('/home/dev/Desktop/picture.png'), undefined);
	assert.ok(model.getIcon('/home/dev/Desktop/new.png'));
	model.takeRetired().forEach(icon => icon.release?.());
	assert.deepEqual(releases, ['/home/dev/Desktop/picture.png']);
	model.dispose();
	assert.equal(onWatch, undefined);
	assert.deepEqual(releases, ['/home/dev/Desktop/picture.png', '/home/dev/Desktop/new.png']);
});

test('file model exposes upstream column priorities and canonical GFile lookup', async () => {
	const folder = '/home/dev/Desktop';
	const path = folder + '/f\u00f6 o.png';
	let names = ['f\u00f6 o.png', 'folder'];
	const model = new XfdesktopFileIconModel({
		env: {}, bus: {call: async () => [false]},
		fs: {readDir: async () => names, stat: async path => ({directory: path.endsWith('/folder'), mimeType: 'image/png', size: 5, mtime: null}), watch: () => () => {}},
		icons: {lookup: async name => ({url: 'icon:' + name})},
		thumbnails: {lookup: async path => ({url: path, releaseId: path}), release: () => {}},
	}, folder, '/home/dev', () => {}, error => {throw error;});
	await model.start();
	const icon = model.getIcon(path);
	assert.equal(model.getIconForFile('file:///home/dev/Desktop/f%C3%B6%20o.png'), icon);
	assert.equal(model.getIconForFile(folder + '/other/../f\u00f6 o.png'), icon);
	assert.equal(model.getIconForFile('trash:///'), model.getIcon('trash:///'));
	assert.equal(model.getIconIter(icon), path);
	assert.equal(model.getIconForFile(folder + '/missing'), undefined);
	assert.equal(model.getValue(path, FileIconColumn.Image), icon.url);
	assert.equal(model.getValue(path, FileIconColumn.TooltipImage), icon.url);
	assert.equal(model.getValue(path, FileIconColumn.ImageOpacity), icon.opacity);
	assert.equal(model.getValue(path, FileIconColumn.Label), icon.label);
	assert.equal(model.getValue(path, FileIconColumn.Row), -1);
	assert.equal(model.getValue(path, FileIconColumn.Row, {row: 2, col: 3}), 2);
	assert.equal(model.getValue(path, FileIconColumn.Col, {row: 2, col: 3}), 3);
	assert.equal(model.getValue(path, FileIconColumn.TooltipText), icon.tooltip);
	assert.equal(model.getValue('trash:///', FileIconColumn.SortPriority), 0);
	assert.equal(model.getValue(folder + '/folder', FileIconColumn.SortPriority), 2);
	assert.equal(model.getValue(path, FileIconColumn.SortPriority), 3);
	model.sortFoldersBeforeFiles = false;
	assert.equal(model.getValue(path, FileIconColumn.SortPriority), 2);
	names = [];
	await model.reload();
	assert.equal(model.getIconIter(icon), undefined);
	model.dispose();
	assert.equal(model.getIconForFile('trash:///'), undefined);
});

test('window icons reflect minimized windows, workspace and monitor, and restore on activation', async () => {
	let handler, activeWorkspace = 0;
	const restored = [];
	const a = { id: 'a', title: 'Terminal', minimized: true, workspace: 0, x: 0, y: 0, width: 100, height: 100 };
	const b = { ...a, id: 'b', workspace: 1 };
	const c = { ...a, id: 'c', skipTaskbar: true };
	const windows = {
		list: () => [a, b, c], subscribe: callback => { handler = callback; return () => { handler = undefined; }; },
		getWorkspace: () => activeWorkspace,
		unminimize: async id => restored.push('restore:' + id),
		activate: async id => restored.push('activate:' + id),
	};
	const model = new XfdesktopWindowIconModel(windows, () => {});
	model.constructed();
	const manager = new XfdesktopWindowIconManager(model, windows);
	const monitor = { id: 'viewport', x: 0, y: 0, width: 500, height: 500 };
	assert.deepEqual(manager.getVisibleItems(monitor).map(item => item.window.id), ['a']);
	activeWorkspace = 1;
	handler({ type: 'workspace-changed', workspace: 1 });
	assert.deepEqual(manager.getVisibleItems(monitor).map(item => item.window.id), ['b']);
	manager.moveIcon('b', 'other', 2, 3);
	assert.deepEqual(manager.getVisibleItems(monitor), []);
	await manager.activate('b');
	assert.deepEqual(restored, ['restore:b', 'activate:b']);
	handler({ type: 'removed', id: 'b' });
	assert.equal(model.getWindow('b'), undefined);
	model.finalize();
	assert.equal(handler, undefined);
});

import { loadIconPositions, saveIconPositions } from './icon-position-yaml.ts';
import { IconPositionStore, getFullWorkareaGeom, tryMigrateIconPositions } from './icon-position-store.ts';
import { readFileSync } from 'node:fs';

test('upstream YAML fixture and emitted indentless sequence round trip', () => {
	const upstream = readFileSync('src/xfce/xfdesktop/fixtures/icon-positions-test.yaml', 'utf8');
	const configs = loadIconPositions(upstream);
	assert.equal(configs[0].monitors.get('abc123Vx').displayName, 'FooCorp 27"');
	assert.equal(configs[1].iconPositions.get('Monkeys Are Nice').lastSeen, 9438943898923n);
	configs[0].iconPositions.set('a:b "# \\ name', { row: 0, col: 1, lastSeen: 18446744073709551615n });
	assert.deepEqual(loadIconPositions(saveIconPositions(configs)), configs);
	assert.deepEqual(loadIconPositions(saveIconPositions([])), []);
	assert.throws(() => loadIconPositions('configs: *alias'));
	assert.throws(() => loadIconPositions('configs:\n- level: 0\n  icons:\n    a:\n      row: 1'));
});

test('icon position store persists guest format atomically and backs up invalid data', async () => {
	let file = 'configs: *bad';
	const operations = [];
	const fs = {
		readFile: async () => new TextEncoder().encode(file),
		renameNoReplace: async (from, to) => operations.push(['rename', from, to]),
		rename: async () => assert.fail('unsafe rename'),
		mkdir: async (...args) => operations.push(['mkdir', ...args]),
		writeFileAtomic: async (path, data) => { file = new TextDecoder().decode(data); operations.push(['write', path]); },
	};
	const store = new IconPositionStore(fs, '/home/dev/.config/xfce4/desktop/icons.screen0.yaml', () => {});
	await store.load();
	assert.equal(operations[0][0], 'rename');
	const cfg = newPositionConfig(PositionLevel.Primary);
	store.configs.assignMonitor(cfg, { id: 'm', displayName: 'M', geometry: { x: 0, y: 0, width: 100, height: 100 } });
	store.configs.setIconPosition(cfg, '/file', 1, 2, 5n);
	await store.dispose();
	assert.deepEqual(operations.slice(1).map(op => op[0]), ['mkdir', 'write']);
	assert.equal(loadIconPositions(file)[0].iconPositions.get('/file').lastSeen, 5n);
});

test('position store explicitly saves a clean configuration, and dispose does not rewrite it', async () => {
	const operations = [];
	const store = new IconPositionStore({
		mkdir: async (...args) => operations.push(['mkdir', ...args]),
		writeFileAtomic: async (path, data) => operations.push(['write', path, new TextDecoder().decode(data)]),
	}, '/config/icons.yaml', () => {});
	await store.save();
	assert.equal(operations.length, 2);
	assert.deepEqual(loadIconPositions(operations[1][2]), []);
	await store.dispose();
	assert.equal(operations.length, 2);
});

test('invalid position reload clears old configs and never replaces an existing backup', async () => {
	const source = 'configs: *bad';
	const operations = [];
	const store = new IconPositionStore({
		readFile: async () => new TextEncoder().encode(source),
		renameNoReplace: async (from, to) => {
			operations.push([from, to]);
			throw Object.assign(Error('File exists'), {code:'EEXIST'});
		},
		rename: async () => assert.fail('unsafe rename'),
	}, '/config/icons.yaml', () => {});
	store.configs.load([newPositionConfig(PositionLevel.Primary)]);
	await assert.rejects(store.load(), {code:'EEXIST'});
	assert.equal(store.configs.getConfigs().length, 0);
	assert.equal(operations.length, 1);
	assert.equal(operations[0][0], '/config/icons.yaml');
	assert.match(operations[0][1], /^\/config\/icons\.invalid-.*\.yaml$/);
	await store.dispose();
});

import { createWorker } from './xfdesktop.worker.ts';
import { IconSelection } from './icon-selection.ts';
import { registerApplication } from './application.ts';
import { desktopRootMenu } from './menu.ts';

test('selection preserves multiple items on drag press and applies keyboard and rubberband operations', () => {
	const selection = new IconSelection();
	selection.setItems([{ id: 'a', row: 0, col: 0 }, { id: 'b', row: 0, col: 1 }, { id: 'c', row: 1, col: 0 }]);
	selection.click('a', false, false);
	selection.click('c', false, true);
	assert.deepEqual([...selection.selected], ['a', 'b', 'c']);
	selection.press('b', false, false, false);
	assert.equal(selection.selected.size, 3);
	selection.release('b', false, true);
	assert.equal(selection.selected.size, 3);
	selection.release('b', true, true);
	assert.deepEqual([...selection.selected], ['a', 'c']);
	selection.click('b', false, false);
	assert.deepEqual([...selection.selected], ['b']);
	selection.moveCursor('left', false, false);
	assert.deepEqual([...selection.selected], ['a']);
	selection.rubberBand(['a', 'c'], new Set(['a']), true);
	assert.deepEqual([...selection.selected], ['c']);
	selection.setItems([{ id: 'a', row: 0, col: 0 }]);
	assert.equal(selection.selected.size, 0);
});

test('native desktop worker starts, updates files, routes actions and persists moved icons', async () => {
	const messages = [], calls = [], files = new Map(), watches = new Map(), listeners = new Map();
	const desktop = '/home/dev/Desktop';
	const settings = new Map([['/desktop-icons/style', 2]]);
	const monitor = { id: 'viewport', x: 0, y: 0, width: 1000, height: 700, scale: 1, primary: true, workarea: { x: 0, y: 28, width: 1000, height: 672 } };
	const missing = path => Object.assign(Error('ENOENT: ' + path), { code: 'ENOENT' });
	files.set(desktop + '/note.txt', new Uint8Array([1]));
	files.set(desktop + '/launch.desktop', new TextEncoder().encode('[Desktop Entry]\nName=Launcher\nPath=/opt/test\n'));
	files.set('/home/dev/Templates/letter.txt', new Uint8Array([9, 8, 7]));
	let signal = 0;
	const channel = {
		prefetch: async () => {},
		getCached: (key, fallback) => settings.get(key) ?? fallback,
		connect: (_name, callback) => { listeners.set(++signal, callback); return signal; },
		disconnect: id => listeners.delete(id),
		setProperty: async (key, value) => { settings.set(key, value); for (const cb of listeners.values()) cb(channel, key, value); },
	};
	const fs = {
		readFile: async path => { if (!files.has(path)) throw missing(path); return files.get(path); },
		readDir: async path => [...files.keys()].filter(p => p.startsWith(path + '/') && !p.slice(path.length + 1).includes('/')).map(p => p.slice(path.length + 1)),
		stat: async path => { if (!files.has(path)) throw missing(path); return { directory: false, size: files.get(path).length, mtime: 0, mimeType: path.endsWith('.desktop') ? 'application/x-desktop' : 'text/plain' }; },
		mkdir: async () => {},
		writeFile: async (path, bytes) => { files.set(path, bytes); watches.get(desktop)?.(); },
		writeFileAtomic: async (path, bytes) => files.set(path, bytes),
		copy: async (from, to) => { files.set(to, files.get(from).slice()); watches.get(desktop)?.(); },
		createExclusive: async (path, bytes) => { if (files.has(path)) throw Object.assign(Error('File exists'), {code:'EEXIST'}); files.set(path, bytes); watches.get(desktop)?.(); },
		copyNoReplace: async (from, to) => { if (files.has(to)) throw Object.assign(Error('File exists'), {code:'EEXIST'}); files.set(to, files.get(from).slice()); watches.get(desktop)?.(); },
		mkdirExclusive: async path => { if (files.has(path)) throw Object.assign(Error('File exists'), {code:'EEXIST'}); files.set(path,new Uint8Array()); watches.get(desktop)?.(); },
		watch: (path, callback) => { watches.set(path, callback); return () => watches.delete(path); },
		openUrl: async path => ({ url: 'blob:' + path, releaseId: path }),
		releaseUrl: () => {},
	};
	const services = {
		env: { HOME: '/home/dev' },
		xfconf: { channel: () => channel },
		fs,
		display: { monitors: () => [monitor], activeMonitor: () => monitor.id, subscribe: () => () => {} },
		windows: { list: () => [], getWorkspace: () => 0, listWorkspaces: () => [{ id: 0, name: 'Workspace 1' }], subscribe: () => () => {} },
		garcon: { load: async () => ({ children: [{ kind: 'item', entry: { id: 'terminal', name: 'Terminal' } }] }), subscribe: () => () => {} },
		icons: { lookup: async name => ({ url: 'icon:' + name }), subscribe: () => () => {} },
		thumbnails: { lookup: async () => undefined, release: () => {} },
		bus: { call: async (...args) => { calls.push(args); return [false]; }, subscribe: () => () => {} },
		launcher: { launch: async entry => calls.push(['launch', entry.id]), spawn: async argv => calls.push(argv), openUri: async () => {} },
	};
	const worker = await createWorker({ id: 'xfdesktop', services, send: (type, payload) => messages.push({ type, payload: structuredClone(payload) }) });
	try {
		const frame = () => messages.findLast(m => m.type === 'desktop-frames').payload[0];
		const menu = messages.findLast(m => m.type === 'desktop-menus').payload;
		assert.ok(messages.some(m => m.type === 'desktop-backdrop'));
		assert.ok(frame().icons.some(icon => icon.label === 'note.txt'));
		assert.equal(desktopRootMenu(menu, 0, false)[0].label, 'Terminal');
		assert.equal(desktopRootMenu(menu, 1, false)[0].action, 'run');
		const template = menu.root.find(item => item.label === 'Create Document').children.find(item => item.label === 'letter');
		assert.ok(template);
		const action = (action, ids = [], extra = {}) => worker.receive({ type: 'desktop-action', payload: { action, ids, monitorId: monitor.id, time: 42, ...extra } });
		await action(template.action);
		assert.equal(messages.findLast(m => m.type === 'desktop-prompt-template').payload.name, 'letter.txt');
		assert.equal(messages.findLast(m => m.type === 'desktop-prompt-template').payload.title, 'Create Document from template "letter.txt"');
		assert.equal(messages.findLast(m => m.type === 'desktop-prompt-template').payload.icon, 'icon:text-plain');
		await action(template.action, [], { value: 'letter.txt' });
		assert.deepEqual(files.get(desktop + '/letter.txt'), new Uint8Array([9, 8, 7]));
		await action(template.action);
		assert.equal(messages.findLast(m => m.type === 'desktop-prompt-template').payload.name, 'letter 1.txt');
		await action('open', [desktop + '/note.txt']);
		assert.ok(calls.some(call => call[3] === 'LaunchFiles'));
		await action('open', [desktop + '/launch.desktop']);
		assert.deepEqual(calls.findLast(call => call[3] === 'Execute')[5], ['/opt/test', 'file:///home/dev/Desktop/launch.desktop', [], 'Broadway', '_TIME42']);
		await action('open-with', [desktop + '/note.txt']);
		assert.deepEqual(calls.findLast(call => call[3] === 'DisplayApplicationChooserDialog')[5], ['file:///home/dev/Desktop/note.txt',true,false,'Broadway','_TIME42']);
		await action('default-app', [desktop + '/note.txt']);
		assert.deepEqual(calls.findLast(call => call[3] === 'DisplayApplicationChooserDialog')[5], ['file:///home/dev/Desktop/note.txt',true,true,'Broadway','_TIME42']);
		await worker.receive({ type:'desktop-drop', payload:{ ids:[], uris:['file:///tmp/input.txt'], targetId:desktop+'/launch.desktop', monitorId:monitor.id, row:0,col:0, action:'copy',time:42 } });
		assert.deepEqual(calls.findLast(call => call[3] === 'Execute')[5], ['file:///home/dev/Desktop','file:///home/dev/Desktop/launch.desktop',['file:///tmp/input.txt'],'Broadway','_TIME42']);
		await action('open', ['trash:///']);
		assert.ok(calls.some(call => call[3] === 'DisplayTrash'));
		await action('application:terminal');
		assert.ok(calls.some(call => call[0] === 'launch' && call[1] === 'terminal'));
		await action('create-folder');
		assert.equal(messages.findLast(m => m.type === 'desktop-prompt-template').payload.name, 'New Folder');
		assert.equal(messages.findLast(m => m.type === 'desktop-prompt-template').payload.title, 'Create New Folder');
		files.set(desktop + '/New Folder', new Uint8Array());
		await action('create-folder');
		assert.equal(messages.findLast(m => m.type === 'desktop-prompt-template').payload.name, 'New Folder 1');
		await action('create-empty');
		assert.equal(messages.findLast(m => m.type === 'desktop-prompt-template').payload.name, 'New Empty File');
		assert.equal(messages.findLast(m => m.type === 'desktop-prompt-template').payload.title, 'Create Document from template "New Empty File"');
		await action('create-empty', [], { value: 'created.txt', row: 2, col: 3 });
		await new Promise(resolve => setTimeout(resolve, 100));
		assert.ok(files.has(desktop + '/created.txt'));
		await action('create-empty', [], { value: ' spaced ' });
		assert.ok(files.has(desktop + '/ spaced '));
		assert.ok(frame().icons.some(icon => icon.label === 'created.txt'));
		await worker.receive({ type: 'desktop-drop', payload: { ids: [desktop + '/note.txt'], uris: [], monitorId: monitor.id, row: 1, col: 4, action: 'move', time: 42 } });
		const moved = frame().icons.find(icon => icon.label === 'note.txt');
		assert.deepEqual([moved.row, moved.col], [1, 4]);
		await action('arrange');
		const arranged = frame().icons.find(icon => icon.label === 'note.txt');
		assert.notDeepEqual([arranged.row, arranged.col], [1, 4]);
		const slotOrder = [...frame().icons].sort((a,b) => a.col-b.col || a.row-b.row);
		assert.ok(slotOrder.findIndex(icon => icon.label === 'created.txt') < slotOrder.findIndex(icon => icon.label === 'note.txt'));
		await worker.receive({ type: 'desktop-drop', payload: { ids: [], uris: ['file:///tmp/a%20b.txt'], monitorId: monitor.id, row: 1, col: 4, action: 'copy', time: 42 } });
		const transfer = calls.findLast(call => call[3] === 'CopyTo');
		assert.ok(transfer);
		assert.ok(JSON.stringify(transfer).includes('a%20b.txt'));
		assert.ok(!JSON.stringify(transfer).includes('%2520'));
		await worker.receive({ type: 'desktop-ready' });
		assert.ok(messages.filter(m => m.type === 'desktop-backdrop').length >= 2);
		assert.deepEqual(messages.filter(m => m.type === 'desktop-error'), []);
	} finally { await worker.dispose(); }
	assert.equal(watches.size, 0);
	assert.equal(listeners.size, 0);
	assert.ok(files.has('/home/dev/.config/xfce4/desktop/icons.screen0.yaml'));
});

test('GApplication registration owns bus name, routes actions and unregisters cleanly', async () => {
	const handlers = new Map(), calls = [];
	const bus = {
		exportObject: (_path, iface, methods) => { handlers.set(iface, methods); return () => handlers.delete(iface); },
		requestName: async name => calls.push(['request', name]),
		releaseName: async name => calls.push(['release', name]),
	};
	const dispose = await registerApplication(bus, { launch: async argv => calls.push(argv) });
	await handlers.get('org.gtk.Actions').Activate(['menu', [{ signature: 'b', value: false }]]);
	assert.deepEqual(calls.at(-1), ['xfdesktop', '--windowlist']);
	await handlers.get('org.freedesktop.Application').ActivateAction(['reload', []]);
	assert.deepEqual(calls.at(-1), ['xfdesktop', '--reload']);
	await handlers.get('org.gtk.Actions').Activate(['debug', [{ signature: 'b', value: false }]]);
	assert.deepEqual(calls.at(-1), ['xfdesktop', '--disable-debug']);
	await assert.rejects(handlers.get('org.gtk.Actions').Activate(['menu', []]));
	await dispose();
	assert.equal(handlers.size, 0);
	assert.deepEqual(calls.at(-1), ['release', 'org.xfce.xfdesktop']);
});

test('dithered horizontal and vertical gradients match the C reference with musl rand_r', () => {
	const color1 = [0.1, 0.2, 0.3, 0.5], color2 = [0.8, 0.6, 0.4, 0.2];
	const horizontal = [26,51,79,255,109,93,85,255,150,113,92,255,184,138,100,255,25,51,79,255,109,93,85,255,150,113,92,255,183,138,99,255,25,50,78,255,109,93,86,255,150,113,92,255,183,138,100,255];
	const vertical = [26,51,79,255,26,51,79,255,25,50,79,255,25,51,79,255,119,102,88,255,120,103,88,255,120,103,88,255,120,102,88,255,172,127,97,255,172,127,97,255,172,127,97,255,172,127,97,255];
	assert.deepEqual([...createGradient(color1, color2, 4, 3, ColorStyle.HorizGradient)], horizontal);
	assert.deepEqual([...createGradient(color1, color2, 4, 3, ColorStyle.VertGradient)], vertical);
});

test('keyboard navigation matches directional traversal, range selection and typeahead', () => {
	const selection = new IconSelection();
	selection.setItems([{ id:'a', label:'Alpha', row:0, col:0 }, { id:'b', label:'Bravo', row:0, col:1 }, { id:'c', label:'Charlie', row:1, col:0 }]);
	selection.click('a', false, false);
	selection.moveCursor('down', false, true);
	assert.equal(selection.cursor, 'c');
	assert.deepEqual([...selection.selected], ['a','c']);
	selection.moveCursor('first', false, true);
	assert.deepEqual([...selection.selected], ['a','c','b']);
	assert.equal(selection.keyboardNavigate('B'), true);
	assert.deepEqual([...selection.selected], ['b']);
	assert.equal(selection.keyboardNavigate('r'), true);
	assert.equal(selection.keyboardNavigate('x'), false);
	assert.deepEqual([...selection.selected], ['b']);
	selection.cancelKeyboardNavigation();
	assert.equal(selection.keyboardNavigate('C'), true);
	assert.deepEqual([...selection.selected], ['c']);
	selection.cancelKeyboardNavigation();
});

import { getSize, iconCellMetrics, itemExtents, defaultIconCellStyle, rectangleContains, rectangleIntersects } from './icon-label-geometry.ts';

test('icon label rectangle and item extents follow upstream integer geometry', () => {
	const style = defaultIconCellStyle;
	const metrics = iconCellMetrics(48, style);
	assert.equal(metrics.labelY, 60);
	assert.equal(metrics.labelWidth, 99);
	assert.equal(metrics.unselectedHeight, 45);
	assert.deepEqual(getSize({x:5,y:7,width:80,height:30}, {x:0,y:0,width:100,height:40}, 4,4,0.25,0.5,false), {x:3,y:1,width:88,height:38});
	assert.deepEqual(getSize({x:5,y:7,width:80,height:30}, {x:0,y:0,width:100,height:40}, 4,4,0.25,0.5,true), {x:9,y:1,width:88,height:38});
	const extents = itemExtents(48,style,{width:48,height:48},{width:80,height:22});
	assert.deepEqual(extents.icon,{x:27,y:6,width:48,height:48});
	assert.deepEqual(extents.text,{x:11,y:60,width:80,height:22});
	assert.ok(rectangleContains(extents.icon,27,6));
	assert.ok(!rectangleContains(extents.icon,75,6));
	assert.ok(rectangleIntersects(extents.text,{x:0,y:60,width:12,height:1}));
});

test('wallpaper cycle timer survives unrelated properties and restarts after new image creation', async t => {
	const prefix = '/backdrop/screen0/monitorBroadway-0/workspace0';
	const props = new Map([
		[prefix + '/last-image', '/wall/a.png'],
		[prefix + '/backdrop-cycle-enable', true],
		[prefix + '/backdrop-cycle-period', CyclePeriod.Seconds],
		[prefix + '/backdrop-cycle-timer', 10],
	]);
	let onChange, watcher, files = ['a.png', 'b.png'];
	const flush = () => new Promise(resolve => setImmediate(resolve));
	const channel = {
		prefetch: async () => {},
		getCached: (key, fallback) => props.get(key) ?? fallback,
		connect: (_, cb) => { onChange = cb; return 1; },
		disconnect() {},
		async setProperty(key, value) { props.set(key, value); onChange(channel, key, value); },
	};
	const fs = {
		watch: (_, cb) => { watcher = cb; return () => {}; },
		readDir: async () => files,
		stat: async () => ({ directory: false, mimeType: 'image/png' }),
		openUrl: async name => ({ url: name, releaseId: name }),
		releaseUrl() {},
	};
	const errors = [];
	t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
	const runtime = new BackdropRuntime(channel, fs, prefix, () => {}, error => errors.push(error));
	try {
		await runtime.start();
		t.mock.timers.tick(6000);
		await channel.setProperty(prefix + '/color-style', 1);
		await flush();
		t.mock.timers.tick(4000);
		await flush();
		assert.equal(props.get(prefix + '/last-image'), '/wall/b.png');
		files = [];
		watcher();
		await flush();
		t.mock.timers.tick(20000);
		await flush();
		assert.equal(props.get(prefix + '/last-image'), '/wall/b.png');
		files = ['c.png'];
		watcher();
		await flush();
		t.mock.timers.tick(10000);
		await flush();
		assert.equal(props.get(prefix + '/last-image'), '/wall/c.png');
		assert.deepEqual(errors, []);
	} finally { runtime.dispose(); }
});

test('remote action priority follows upstream option table rather than argv order', () => {
	assert.deepEqual(handleOption(parseRemoteOptions(['xfdesktop', '-ARQ'])), { name: 'quit' });
	assert.deepEqual(handleOption(parseRemoteOptions(['xfdesktop', '--arrange', '-W', '-M'])), { name: 'menu', argument: true });
	assert.deepEqual(handleOption(parseRemoteOptions(['xfdesktop', '-de'])), { name: 'debug', argument: true });
	assert.equal(handleOption(parseRemoteOptions(['xfdesktop', '--', '--reload'])), undefined);
	assert.throws(() => parseRemoteOptions(['xfdesktop', '--unknown']));
	assert.equal(checkBoolOption(new Map([['x', 'true']]), 'x', false), false);
	assert.equal(checkBoolOption(new Map([['x', false]]), 'x', true), false);
});

test('libxfce4ui filename validation permits whitespace warnings and counts Unicode characters', () => {
	assert.equal(checkFilename('').valid, false);
	assert.equal(checkFilename('a/b').tooltip, 'Directory separator illegal in filename');
	assert.equal(checkFilename('a', 0).tooltip, 'Filename is too long');
	assert.equal(checkFilename('🙂', 1).valid, true);
	assert.deepEqual(checkFilename(' name '), { valid: true, icon: '', tooltip: '', whitespaceWarning: true });
	assert.equal(checkFilename('  ').valid, true);
	assert.equal(checkFilename('.').valid, true);
});

import { buildWindowListMenu, windowListSettings } from './windowlist.ts';

test('window list defaults to flat workspace headings and honors live xfconf flags', () => {
	const windows = [
		{id: 'a', title: 'Active', workspace: 0, active: true, icon: 'icon:a'},
		{id: 'b', title: 'Minimized', workspace: 1, minimized: true, urgent: true},
		{id: 'c', title: 'Pinned', workspace: -1, sticky: true},
		{id: 'd', title: 'Hidden', workspace: 0, skipPager: true},
	];
	const service = { list: () => windows, listWorkspaces: () => [{id: 0, name: 'One'}, {id: 1, name: 'Two'}], getWorkspace: () => 0 };
	const settings = windowListSettings((_, fallback) => fallback);
	const menu = buildWindowListMenu(service, settings);
	assert.deepEqual(menu.map(entry => entry.label), ['One', 'Active', 'Pinned', 'Two', '[Minimized]', 'Pinned']);
	assert.equal(menu[0].action, 'workspace:0');
	assert.equal(menu[1].bold, true);
	assert.equal(menu[1].url, 'icon:a');
	assert.equal(menu[3].italic, true);
	const filtered = buildWindowListMenu(service, { ...settings, all: false, stickyOnce: true, urgent: true, icons: false, submenus: true });
	assert.deepEqual(filtered[0].children.map(entry => entry.label), ['Active', 'Pinned']);
	assert.equal(filtered[0].children[0].url, undefined);
	assert.equal(filtered[2].label, 'Urgent Windows');
	assert.equal(filtered[3].action, 'window:b');
	assert.deepEqual(buildWindowListMenu(service, { ...settings, show: false }), []);
});

import { DesktopMenu, menuPopulate, buildMenuCache, fileContextMenu, menuWidgetScale } from './menu.ts';

test('menu cache preserves lookup symbolic metadata for root, nested and file context menu icons', async () => {
	const services = {
		icons: {lookup: async (name,size,scale,options) => {
			if (name==='view-sort-ascending') assert.equal(options?.gicon,true);
			return {url:'icon:'+name,symbolic:['insert-link','view-sort-ascending','folder','document-open'].includes(name)};
		}},
		garcon:{load:async()=>({children:[{kind:'menu',name:'Tools',icon:'folder',children:[{kind:'item',entry:{id:'test',name:'Test',icon:'insert-link'}}]}]})},
		display:{monitors:()=>[],activeMonitor:()=>undefined},
		windows:{list:()=>[],listWorkspaces:()=>[],getWorkspace:()=>0},
	};
	const {cache}=await buildMenuCache(services,{showApps:true,showAppIcons:true,canCycle:false,canPaste:false});
	assert.equal(cache.root.find(entry=>entry.action==='create-link').symbolic,true);
	assert.equal(cache.root.find(entry=>entry.action==='arrange').symbolic,true);
	assert.equal(cache.root.find(entry=>entry.action==='create-folder').symbolic,false);
	assert.equal(cache.applications[0].symbolic,true);
	assert.equal(cache.applications[0].children[0].symbolic,true);
	assert.equal(desktopRootMenu(cache,1,false).find(entry=>entry.action==='arrange').symbolic,true);
	assert.equal(fileContextMenu([{kind:'regular',directory:true,path:'/Desktop/folder'}],cache,true,false).find(entry=>entry.action==='open').symbolic,true);
	assert.equal(structuredClone(cache).icons['create-link'].symbolic,true);
});

test('desktop menu requests physical-density icons on the active monitor', async () => {
	const requests = [];
	let active = 'hidpi';
	const display = {monitors:()=>[{id:'normal',scale:1},{id:'hidpi',scale:2}],activeMonitor:()=>active};
	const services = {
		display,
		icons:{lookup:async(name,size,scale,options)=>{requests.push({name,size,scale,gicon:options?.gicon});return {url:name+'@'+scale,symbolic:true};}},
		garcon:{load:async()=>({children:[{kind:'menu',name:'Tools',icon:'folder',children:[{kind:'item',entry:{id:'test',name:'Test',icon:'test-icon'}}]}]})},
		windows:{list:()=>[],listWorkspaces:()=>[],getWorkspace:()=>0},
	};
	const options = {showApps:true,showAppIcons:true,canCycle:false,canPaste:false};
	assert.equal(menuWidgetScale(display),2);
	const hi = (await buildMenuCache(services,options)).cache;
	assert.equal(hi.root.find(entry=>entry.action==='create-link').url,'insert-link@2');
	assert.ok(requests.every(request=>request.size===16&&request.scale===2));
	assert.deepEqual(requests.find(request=>request.name==='insert-link'),{name:'insert-link',size:16,scale:2,gicon:true});
	assert.equal(hi.applications[0].children[0].url,'test-icon@2');
	active='normal'; requests.length=0;
	const lo = (await buildMenuCache(services,options)).cache;
	assert.equal(lo.root.find(entry=>entry.action==='arrange').url,'view-sort-ascending@1');
	assert.ok(requests.every(request=>request.scale===1));
	assert.equal(menuWidgetScale({monitors:()=>[],activeMonitor:()=>undefined}),1);
});

test('desktop menu lifecycle matches show and icon setting resets and lazy Garcon loading', async () => {
	let loads = 0, settingsChanged, garconChanged, disconnected = 0, unsubscribed = 0;
	const channel = {
		getCached: (path, fallback) => path === '/desktop-menu/show' ? false : fallback,
		connect: (_, callback) => { settingsChanged = callback; return 7; },
		disconnect: id => { assert.equal(id, 7); disconnected++; },
	};
	const garcon = {load: async () => { loads++; return {children: []}; }, subscribe: cb => { garconChanged = cb; return () => unsubscribed++; }};
	const menu = new DesktopMenu(garcon, () => {});
	menu.init(channel);
	await menu.load();
	assert.equal(loads, 0);
	settingsChanged(channel, '/desktop-menu/show', undefined);
	await menu.load(); await menu.load();
	assert.equal(loads, 1);
	garconChanged(); await menu.load();
	assert.equal(loads, 2);
	settingsChanged(channel, '/desktop-menu/show-icons', false);
	assert.equal(menu.showIcons, false);
	settingsChanged(channel, '/desktop-menu/show', false);
	assert.deepEqual(await menu.load(), []);
	settingsChanged(channel, '/desktop-menu/show', true);
	await menu.load();
	assert.equal(loads, 3);
	assert.deepEqual(menuPopulate([], [], true), [{kind:'separator'}, {kind:'submenu', label:'Applications', children:[], url:undefined}]);
	assert.equal(menuPopulate(null, [], false), null);
	menu.cleanup(channel);
	assert.equal(disconnected, 1); assert.equal(unsubscribed, 1);
});

import { WindowListMenu, windowlistPopulate, workspaceActionTarget, workspaceRemovalPrompt, activateWindowListItem } from './windowlist.ts';

test('window list lifecycle resets visibility and disconnects only its own channel', () => {
	let handler, disconnects = 0, updates = 0;
	const channel = { getCached: (path, fallback) => path === '/windowlist-menu/show' ? false : fallback, connect: (_, cb) => { handler = cb; return 1; }, disconnect: () => disconnects++ };
	const menu = new WindowListMenu(() => updates++);
	menu.init(channel);
	assert.equal(menu.settings().show, false);
	handler(channel, '/windowlist-menu/show', undefined);
	assert.equal(menu.settings().show, true);
	handler(channel, '/windowlist-menu/show-icons', false);
	assert.equal(updates, 2);
	assert.equal(windowlistPopulate(null, [], false), null);
	assert.equal(windowlistPopulate([], [], true)[1].label, 'Window List');
	menu.cleanup({});
	assert.equal(disconnects, 0);
	menu.cleanup(channel);
	assert.equal(disconnects, 1);
});

test('authoritative window state overrides stale window list and sorts by actual stacking index', () => {
	const windows = [{id:'a', title:'A', workspace:0, minimized:false}, {id:'b', title:'B', workspace:0}, {id:'c', title:'C', workspace:0}];
	const states = new Map([
		['a', {id:'a', workspace:0, stackingIndex:3, shaded:true, minimized:true, skipTaskbar:false, skipPager:false}],
		['b', {id:'b', workspace:0, stackingIndex:0, shaded:false, minimized:false, skipTaskbar:false, skipPager:false}],
		['c', {id:'c', workspace:0, stackingIndex:1, shaded:false, minimized:false, skipTaskbar:false, skipPager:true}],
	]);
	const provider = {get: id => states.get(id), list: () => [...states.values()], subscribe: () => () => {}};
	const list = {list: () => windows, listWorkspaces: () => [{id:0,name:'One'}], getWorkspace: () => 0};
	assert.deepEqual(buildWindowListMenu(list, windowListSettings((_, fallback) => fallback), provider).map(i=>i.label), ['One','B','=A=']);
});

import { formatTimeForDisplay, parseKeyFile, queryKeyFile, keyFileString, keyFileLocaleString, getDisplayName } from './file-utils.ts';

test('file time uses upstream local calendar day branches in C locale', () => {
	const seconds = (year, month, day) => new Date(year, month, day, 12, 34, 56).getTime() / 1000;
	const now = new Date(2026, 10, 25, 1, 0, 0);
	assert.equal(formatTimeForDisplay(0, now), 'Unknown');
	assert.equal(formatTimeForDisplay(seconds(2026,10,25), now), 'Today at 12:34:56');
	assert.equal(formatTimeForDisplay(seconds(2026,10,24), now), 'Yesterday at 12:34:56');
	assert.equal(formatTimeForDisplay(seconds(2026,10,23), now), 'Monday at 12:34:56');
	assert.equal(formatTimeForDisplay(seconds(2026,10,18), now), '11/18/26 at 12:34:56');
	assert.equal(formatTimeForDisplay(seconds(2026,10,26), now), '11/26/26 at 12:34:56');
});

test('desktop name lookup follows GLib key file errors, locale fallbacks and literal whitespace', async () => {
	const encoder = new TextEncoder();
	const bytes = encoder.encode('[Desktop Entry]\n Name =   Base  \nName[sr@latin]=Latin\nName[sr_RS]=Serbian\nName[fr]=Français\nIcon=x\\q\n');
	const group = parseKeyFile(bytes).get('Desktop Entry');
	assert.equal(keyFileString(group, 'Name'), 'Base  ');
	assert.equal(keyFileString(group, 'Icon'), undefined);
	assert.equal(keyFileLocaleString(group, 'Name', 'sr_RS.UTF-8@latin'), 'Latin');
	assert.equal(keyFileLocaleString(group, 'Name', 'sr_ME.UTF-8@latin'), 'Latin');
	assert.equal(keyFileLocaleString(group, 'Name', 'fr_CA.UTF-8'), 'Français');
	assert.throws(() => parseKeyFile(encoder.encode('Name=x\n')));
	assert.throws(() => parseKeyFile(encoder.encode('[Desktop Entry] # hi\nName=x\n')));
	assert.equal(parseKeyFile(new Uint8Array()).size, 0);
	assert.equal(keyFileString(parseKeyFile(encoder.encode('[Desktop Entry]\nName=\uFFFD')).get('Desktop Entry'), 'Name'), '\uFFFD');
	assert.equal(keyFileString(parseKeyFile(new Uint8Array([...encoder.encode('[Desktop Entry]\nName='),255])).get('Desktop Entry'), 'Name'), undefined);
	const info = { name:'a.desktop', mimeType:'application/x-desktop', displayName:'a' };
	assert.equal(await getDisplayName('/a.desktop', info, async()=>bytes, 'fr_CA'), 'Français');
	assert.equal(await getDisplayName('/a.desktop', info, async()=>bytes, 'C.UTF-8', 'zz:fr'), 'Français');
	assert.equal(await getDisplayName('/a.desktop', info, async()=>bytes, 'C.UTF-8', 'zz:C:fr'), 'Base  ');
	assert.equal(await getDisplayName('/a.desktop', info, async()=>bytes, 'fr_CA', ''), 'Français');
	assert.equal(await getDisplayName('/a.desktop', info, async()=>encoder.encode('Name=x'), 'C'), 'a');
	assert.equal(await getDisplayName('/a.desktop', {...info,mimeType:'text/plain'}, async()=>bytes, 'fr'), 'a');
});

test('key file retains comments, translations and original bytes; cancellation aborts lookup', async () => {
	const bytes = new TextEncoder().encode('# top\n\n# second\n[A]\n# first\nName=a\n\n# next\nOther=x\n# group\n[B]\n  # spaces\nName=b\n# tail\n');
	const file = await queryKeyFile('/data', async () => bytes);
	assert.deepEqual(file.source, bytes);
	assert.equal(file.getComment(null), ' top\n\n second');
	assert.equal(file.getComment('A'), ' top\n\n second');
	assert.equal(file.getComment('A', 'Name'), ' first');
	assert.equal(file.getComment('A', 'Other'), '\n next');
	assert.equal(file.getComment('B'), ' group');
	assert.equal(file.getComment('B', 'Name'), '  # spaces');
	const values = new Map([['Name','base'],['Name[fr_CA.UTF-8]','encoding'],['Name[fr_CA]','territory'],['Name[C]','ignored'],['Name[POSIX]','posix']]);
	assert.equal(keyFileLocaleString(values,'Name','fr_CA.UTF-8'),'encoding');
	assert.equal(keyFileLocaleString(values,'Name','C.UTF-8'),'base');
	assert.equal(keyFileLocaleString(values,'Name','POSIX'),'posix');
	const abort = new AbortController();
	abort.abort();
	await assert.rejects(queryKeyFile('/data', async () => { throw Error('must not read'); }, abort.signal), {name:'AbortError'});
});

test('URI list extraction and local file parse names follow GLib/GIO vectors', () => {
	assert.deepEqual(fileListFromString(' # indented\n# comment\r\n file:///a \t\r\nfile:///b\rfile:///c\nfoo\n\t\nfile:///a%20b\n'), ['# indented','/a','/b','foo','/a b']);
	assert.equal(localFilePath('file:///a%2Fb'), undefined);
	assert.equal(localFilePath('file:///a%FF'), undefined);
	assert.equal(localFilePath('file://localhost/a%20b'), '/a b');
	assert.equal(localFilePath('file:///a/../b'), '/b');
	assert.equal(localFilePath('FILE:/foo'), '/foo');
	assert.equal(localFilePath('file://server/share/path'), '/share/path');
	assert.equal(localFilePath('file://user@server/foo'), undefined);
	assert.equal(localFilePath('file:///a#fragment'), '/a');
	assert.equal(localFilePath('file:///a?param'), '/a');
	assert.equal(fileUri('/home/foo/../bar//x/'), 'file:///home/bar/x');
	assert.equal(fileUri("//foo/bar"), 'file:////foo/bar');
	assert.equal(fileUri("/a!$&'()*+,;=:@[]#%?"), "file:///a!$&'()*+,%3B=:@%5B%5D%23%25%3F");
	assert.equal(fileListToString(['/abc\nline'], '', true), 'file:///abc%0Aline');
	assert.equal(fileListToString(['/é😀'], '', true), '/é😀');
	assert.equal(fileListToString(['file:///a%20b','trash:///abc%20def'], 'copy\n', true), 'copy\n/a b\ntrash:///abc%20def');
	assert.deepEqual(fileIconListToFileList([{path:'/a'},{path:null},{path:''},{path:'trash:///'}]), ['/a','trash:///']);
});

test('window icon model exposes upstream columns and preserves positions across changes', () => {
	let callback;
	let changes = 0;
	const window = { id: 'w', title: 'Terminal', icon: 'terminal' };
	const model = new XfdesktopWindowIconModel({
		list: () => [window],
		subscribe: fn => { callback = fn; return () => { callback = undefined; }; },
	}, () => changes++);
	model.constructed();
	assert.equal(model.getWindowIter(window), 'w');
	assert.equal(model.getValue('w', WindowIconColumn.Image), 'terminal');
	assert.equal(model.getValue('w', WindowIconColumn.TooltipImage), 'terminal');
	assert.equal(model.getValue('w', WindowIconColumn.ImageOpacity), 0.65);
	assert.equal(model.getValue('w', WindowIconColumn.Row), -1);
	assert.equal(model.getValue('w', WindowIconColumn.Col), -1);
	assert.equal(model.getValue('w', WindowIconColumn.SortPriority), undefined);
	model.setPosition('w', 2, 3);
	model.setPosition('w', -2, 7);
	callback({ type: 'changed', window: { ...window, title: 'Changed', icon: undefined } });
	assert.equal(model.getValue('w', WindowIconColumn.Label), 'Changed');
	assert.equal(model.getValue('w', WindowIconColumn.TooltipText), 'Changed');
	assert.equal(model.getValue('w', WindowIconColumn.Image), undefined);
	assert.equal(model.getValue('w', WindowIconColumn.Row), 2);
	assert.equal(model.getValue('w', WindowIconColumn.Col), 3);
	callback({ type: 'removed', id: 'w' });
	assert.equal(model.getWindowIter(window), undefined);
	assert.equal(model.getValue('w', WindowIconColumn.Label), undefined);
	callback({ type: 'changed', window });
	assert.equal(model.getWindow('w'), undefined);
	assert.equal(changes, 3);
	model.finalize();
	assert.equal(callback, undefined);
});

test('icon grid releases a slot without disturbing another occupant and can restore positions', () => {
	const view = new XfdesktopIconView(buildGridParams(216, 216, 100));
	const a = { id: 'a', row: 0, col: 0, placed: false };
	const b = { id: 'b', row: 1, col: 1, placed: false };
	view.placeItems([a, b]);
	assert.equal(view.widgetCoordsToItem(108, 108), b);
	view.unplaceItem(a);
	assert.equal(view.widgetCoordsToItem(8, 8), undefined);
	assert.equal(view.widgetCoordsToItem(108, 108), b);
	assert.deepEqual([a.row, a.col], [0, 0]);
	assert.equal(view.placeItem(a, true), true);
	view.tempUnplaceItems([a, b]);
	assert.equal(a.placed, false);
	assert.equal(b.placed, false);
	view.placeItems([a, b]);
	assert.deepEqual([a.row, a.col, b.row, b.col], [0, 0, 1, 1]);
});

test('legacy icon migration picks newer 4.18 filename and translates only its monitor slots', async () => {
	const left = { x: 0, y: 0, width: 208, height: 216 };
	const right = { x: 208, y: 0, width: 208, height: 216 };
	const workareas = [left, right];
	assert.deepEqual(getFullWorkareaGeom(workareas), { x: 0, y: 0, width: 416, height: 216 });
	assert.equal(getFullWorkareaGeom([]), null);
	assert.deepEqual(gridGeometryForMetrics(getFullWorkareaGeom(workareas), right, 100), { first: {row: 0, col: 2}, last: {row: 1, col: 3} });
	const files = new Map([
		['/config/xfce4/desktop/icons.screen0-416x216.rc', [5, '[older]\nrow=0\ncol=2\n']],
		['/etc/xdg/xfce4/desktop/icons.screen0-400x200.rc', [6, '[left]\nrow=0\ncol=1\n[File [name]]\nrow=1\ncol=3\n[missing]\nrow=0\n']],
	]);
	let reads = 0;
	const fs = {
		stat: async path => {
			const file = files.get(path);
			if (!file) throw Object.assign(Error('missing'), { code: 'ENOENT' });
			return { mtime: file[0], directory: false };
		},
		readFile: async path => { reads++; return new TextEncoder().encode(files.get(path)[1]); },
	};
	let migrated = [];
	const channel = { getCached: () => migrated, setProperty: async (key, ids) => {
		assert.equal(key, '/desktop-icons/file-icons/migrated-4.19');
		migrated = ids;
	} };
	const dirs = ['/config', '/etc/xdg'];
	const cfg = await tryMigrateIconPositions(fs, channel, dirs, 'right', right, workareas, PositionLevel.Secondary, 100);
	assert.deepEqual([...cfg.iconPositions], [['File [name]', { row: 1, col: 1, lastSeen: 0n }]]);
	assert.deepEqual(migrated, ['right']);
	assert.equal(await tryMigrateIconPositions(fs, channel, dirs, 'right', right, workareas, PositionLevel.Secondary, 100), null);
	assert.equal(reads, 1);
	const cfgLeft = await tryMigrateIconPositions(fs, channel, dirs, 'left', left, workareas, PositionLevel.Primary, 100);
	assert.deepEqual([...cfgLeft.iconPositions], [['left', { row: 0, col: 1, lastSeen: 0n }]]);
	assert.deepEqual(migrated, ['right', 'left']);
	files.clear();
	files.set('/config/xfce4/desktop/icons.screen.latest.rc', [1, '[out]\nrow=9\ncol=9\n']);
	assert.equal(await tryMigrateIconPositions(fs, channel, dirs, 'empty', left, workareas, PositionLevel.Primary, 100), null);
	assert.deepEqual(migrated, ['right', 'left']);
});

import { newRegularFileIcon, isFileHidden, readDesktopRc } from './file-icons/xfdesktop-regular-file-icon.ts';

test('XfceRc desktop fields tolerate invalid lines and use literal locale and escape rules', () => {
	const bytes = new TextEncoder().encode('[Desktop Entry]\ninvalid line\nHidden = YES  \nComment=base\nComment[fr]=a\\s\\ b\\n\nComment[fr_CA]=region\nComment[de]=German\n');
	assert.equal(readDesktopRc(bytes, 'C').get('Hidden'), 'YES');
	assert.equal(readDesktopRc(bytes, 'fr_CA.UTF-8').get('Comment'), 'region');
	assert.equal(readDesktopRc(bytes, 'fr_FR.UTF-8').get('Comment'), 'a\\s b\n');
	assert.equal(readDesktopRc(bytes, 'fr_FR.UTF-8', 'de:fr').get('Comment'), 'German');
	assert.equal(readDesktopRc(bytes, 'fr_FR.UTF-8', 'C:fr').get('Comment'), 'base');
});

test('desktop visibility follows Xfce session restrictions and backup rules without dimming icons', async () => {
	const info = { directory: false, size: 5, mtime: 0, mimeType: 'application/x-desktop' };
	const services = {
		env: { LANG: 'C.UTF-8' },
		fs: { readFile: async () => new TextEncoder().encode('[Desktop Entry]\nName=Example\nHidden=yes\n') },
		icons: { lookup: async name => ({ url: 'icon:' + name }) },
	};
	const icon = await newRegularFileIcon('/Desktop/app.desktop', info, services, 48, 1, true);
	assert.equal(icon.label, 'Example');
	assert.equal(icon.hidden, true);
	assert.equal(icon.opacity, 1);
	assert.equal(isFileHidden('file~', { ...info, mimeType: 'text/plain', hidden: false }), true);
	assert.equal(isFileHidden('app.desktop', info, new Map([['OnlyShowIn', 'GNOME;XFCE;']])), false);
	assert.equal(isFileHidden('app.desktop', info, new Map([['OnlyShowIn', 'GNOME;XFCE']])), true);
	assert.equal(isFileHidden('app.desktop', info, new Map([['NotShowIn', 'XFCE;']])), true);
	assert.equal(isFileHidden('app.desktop', info, new Map([['NotShowIn', 'NOTXFCE;']])), false);
	assert.equal(isFileHidden('app.desktop', info, new Map([['Hidden', 'ON']])), true);
});

test('window icon single selection rejects select-all, rubberband and unplaced items', () => {
	const selection = new IconSelection();
	selection.setItems([{id:'a',row:0,col:0}, {id:'b',row:0,col:1}, {id:'c',row:-1,col:-1}]);
	selection.selectAll();
	assert.deepEqual([...selection.selected], ['a','b']);
	selection.setSelectionMode('single');
	assert.equal(selection.getSelectionMode(), 'single');
	assert.deepEqual([...selection.selected], ['b']);
	selection.selectAll();
	selection.rubberBand(['a'], new Set(), false);
	assert.deepEqual([...selection.selected], ['b']);
	selection.click('a', true, false);
	assert.deepEqual([...selection.selected], ['a']);
	assert.equal(selection.selectItem('c'), false);
	assert.equal(selection.unselectItem('a'), true);
	assert.equal(selection.selected.size, 0);
});

test('window monitor override clears on monitor removal or window identity replacement', () => {
	let handler;
	const win = { id: 'w', title: 'Window', minimized: true, workspace: 0, x: 20, y: 0, width: 100, height: 100 };
	const windows = { list: () => [win], getWorkspace: () => 0, subscribe: cb => { handler = cb; return () => {}; } };
	const model = new XfdesktopWindowIconModel(windows, () => {});
	model.constructed();
	const manager = new XfdesktopWindowIconManager(model, windows);
	const a = { id: 'a', x: 0, y: 0, width: 500, height: 500 };
	const b = { id: 'b', x: 500, y: 0, width: 500, height: 500 };
	manager.moveIcon('w', b, 1, 2, a.id);
	assert.equal(manager.getVisibleItems(a).length, 0);
	assert.equal(manager.getVisibleItems(b).length, 1);
	manager.moveIcon('w', b, 3, 4, b.id);
	assert.equal(manager.getVisibleItems(b)[0].row, 3);
	manager.moveIcon('w', a, 0, 0, b.id);
	assert.equal(manager.getVisibleItems(a).length, 1);
	assert.equal(manager.getVisibleItems(b).length, 0);
	manager.moveIcon('w', b, 0, 0, a.id);
	manager.clearMonitorOverride(b.id);
	assert.equal(manager.getVisibleItems(a).length, 1);
	manager.moveIcon('w', b, 0, 0, a.id);
	handler({ type: 'removed', id: 'w' });
	handler({ type: 'added', window: win });
	assert.equal(manager.getVisibleItems(a).length, 1);
	assert.equal(manager.getVisibleItems(b).length, 0);
	model.finalize();
});

import { formatFileSize, contentTypeDescription } from './file-icons/xfdesktop-file-icon.ts';
import { newSpecialFileIcon } from './file-icons/xfdesktop-special-file-icon.ts';

test('file tooltip sizes match GLib SI rounding and MIME comments come from the guest database', async () => {
	const cases = [[0,'0 bytes'],[1,'1 byte'],[999,'999 bytes'],[1000,'1.0\u00a0kB'],[1050,'1.1\u00a0kB'],[1150,'1.1\u00a0kB'],[1250,'1.2\u00a0kB'],[999950,'1000.0\u00a0kB'],[1000000,'1.0\u00a0MB']];
	for (const [size, expected] of cases) assert.equal(formatFileSize(size), expected);
	const readFile = async path => {
		if (path !== '/usr/share/mime/text/plain.xml') throw Error('missing');
		return new TextEncoder().encode('<mime-type><comment xml:lang="fr">Texte</comment><comment>Text &amp; notes</comment></mime-type>');
	};
	assert.equal(await contentTypeDescription('text/plain', readFile, ['/home/dev/.local/share','/usr/share']), 'Text & notes');
	assert.equal(await contentTypeDescription('application/x-unheard-of', readFile, ['/usr/share']), 'application/x-unheard-of type');
	const icon = await newSpecialFileIcon('home', '/home/dev', {
		fs: { stat: async () => ({size: 1250, mtime: 0, directory: true}) },
		icons: {lookup: async () => ({url:'home'})},
	}, 48, 1);
	assert.match(icon.tooltip, /^Home\nSize: 1\.2\u00a0kB\nLast modified: /);
});

import { compareIconLabels } from './icon-view.ts';

test('icon labels use guest GLib C.UTF-8 collation rather than browser locale', () => {
	assert.ok(compareIconLabels('a', 'B') > 0);
	assert.ok(compareIconLabels('A', 'a') < 0);
	assert.ok(compareIconLabels('z', '\u00e4') < 0);
	assert.equal(compareIconLabels('\u00e9', 'e\u0301'), 0);
	assert.equal(compareIconLabels('\u2460', '1'), 0);
	assert.equal(compareIconLabels('\ufb01', 'fi'), 0);
	assert.ok(compareIconLabels('\u{1f600}', '\ue000') > 0);
});

test('arrange grid uses ascending priorities, descending labels and reverse equal-label insertion', () => {
	const view = new XfdesktopIconView(buildGridParams(316, 216, 100));
	const items = ['a', 'b', 'c', 'd', 'e'].map(id => ({id, row: -1, col: -1, placed: false}));
	const model = new Map([
		['a', {label: 'a', priority: 1}],
		['b', {label: 'z', priority: 0}],
		['c', {label: 'a', priority: 1}],
		['d', {label: null, priority: 0}],
	]);
	view.placeItems(items);
	view.sortIcons(items, item => model.get(item.id) ?? null, true);
	assert.equal(view.itemInGridSlot(0, 0).id, 'b');
	assert.equal(view.itemInGridSlot(1, 0).id, 'd');
	assert.equal(view.itemInGridSlot(0, 1).id, 'c');
	assert.equal(view.itemInGridSlot(1, 1).id, 'a');
	assert.deepEqual([items[4].row, items[4].col, items[4].placed], [-1, -1, false]);
	view.sortIcons(items, item => model.get(item.id) ?? null);
	assert.equal(view.itemInGridSlot(0, 0).id, 'd');
	assert.equal(view.itemInGridSlot(1, 0).id, 'b');
});

test('file enumeration failure preserves existing rows and thumbnail leases', async () => {
	let fail = false, statFail = false;
	let changes = 0;
	const errors = [], releases = [];
	const model = new XfdesktopFileIconModel({
		env: {},
		bus: {call: async () => [false]},
		fs: {
			readDir: async () => { if (fail) throw Error('enumeration failed'); return ['image.png', 'image.png']; },
			stat: async path => {
				if (statFail && path.endsWith('.png')) throw Object.assign(Error('metadata unavailable'), {code:'EIO'});
				return {directory:false,mimeType:'image/png',size:5,mtime:0};
			},
			readFile: async () => { throw Error('no MIME database'); },
			watch: () => () => {},
		},
		icons: {lookup:async name => ({url:name})},
		thumbnails: {lookup:async path => ({url:path,releaseId:path}), release:id => releases.push(id)},
	}, '/home/dev/Desktop', '/home/dev', () => changes++, error => errors.push(error.message));
	await model.start();
	const path = '/home/dev/Desktop/image.png';
	const icon = model.getIcon(path);
	fail = true;
	await model.reload();
	assert.equal(model.getIcon(path), icon);
	assert.equal(changes, 1);
	assert.deepEqual(releases, []);
	assert.deepEqual(errors, ['enumeration failed']);
	fail = false;
	statFail = true;
	await model.reload();
	assert.equal(model.getIcon(path), icon);
	model.takeRetired().forEach(icon => icon.release?.());
	assert.deepEqual(releases, []);
	model.dispose();
	assert.deepEqual(releases, [path]);
});

test('window-list icon raster uses exact device dimensions and minimized pixelation', async () => {
	const {renderWindowListIcon, prepareWindowListIcons} = await import('./windowlist.js');
	const {encodePixbufPng} = await import('../../vgtk/theme/pixbufPng.js');
	const {decodePixbufPng} = await import('../../vgtk/theme/pixbufPaint.js');
	const source = {width:2,height:1,hasAlpha:true,data:Uint8Array.of(200,100,50,255,200,100,50,255)};
	const png = await encodePixbufPng(source);
	const normal = await decodePixbufPng(await renderWindowListIcon(png,2,100));
	assert.deepEqual([normal.width,normal.height],[32,32]);
	assert.deepEqual([...normal.data.slice(0,4)],[200,100,50,255]);
	const faded = await decodePixbufPng(await renderWindowListIcon(png,2,50));
	assert.deepEqual([...faded.data.slice(0,4)],[189,189,189,255]);
	assert.deepEqual([...faded.data.slice(4,8)],[113,78,60,255]);
	const url = 'data:image/png;base64,' + Buffer.from(png).toString('base64');
	const items = [{kind:'item',url,windowIconSaturation:50}];
	await prepareWindowListIcons(items,1);
	const result = await decodePixbufPng(Buffer.from(items[0].url.split(',')[1],'base64'));
	assert.deepEqual([result.width,result.height],[16,16]);
	assert.deepEqual([...result.data.slice(0,4)],[189,189,189,255]);
});

test('workspace actions use explicit group capabilities, last workspace and confirmation', async () => {
	const workspaces = [{ id:0,name:'One' }, { id:1,name:'Two' }, { id:2,name:'Three' }];
	const group = { id:'group:one', workspaceIds:[0,1], activeWorkspace:0, canCreate:true, removableWorkspaceIds:[1] };
	const calls = [];
	const groups = { listGroups: () => [group, { id:'second', workspaceIds:[2], activeWorkspace:2, canCreate:false, removableWorkspaceIds:[2] }],
		createWorkspace: async id => calls.push(['create',id]), removeWorkspace: async (id,ws) => calls.push(['remove',id,ws]) };
	const service = { list:()=>[], listWorkspaces:()=>workspaces, getWorkspace:()=>0 };
	const settings = windowListSettings((_,fallback)=>fallback);
	assert.equal(buildWindowListMenu(service,settings).some(item=>item.action?.startsWith('workspace-add:')),false);
	const menu = buildWindowListMenu(service,settings,undefined,groups,{add:'add.png',remove:'remove.png'});
	assert.equal(menu.find(item=>item.action==='workspace-add:group%3Aone').url,'add.png');
	assert.equal(menu.find(item=>item.action==='workspace-remove:group%3Aone:1').label,'Remove Workspace "Two"');
	assert.equal(menu.find(item=>item.action==='workspace-remove:second:2').sensitive,false);
	assert.equal(workspaceActionTarget(groups,'workspace-remove:second:2'),undefined);
	assert.equal(workspaceActionTarget(groups,'workspace-remove:group%3Aone:0'),undefined);
	assert.equal(workspaceActionTarget(groups,'workspace-remove:group%3Aone:1').workspaceId,1);
	assert.deepEqual(workspaceRemovalPrompt(workspaces[1],workspaces[0]),{title:'Remove Workspace',primary:"Do you really want to remove workspace 'Two'?",secondary:"You are currently on workspace 'One'."});
	assert.equal(buildWindowListMenu(service,{...settings,workspaceActions:false},undefined,groups).some(item=>item.action?.startsWith('workspace-add:')),false);
	const windows = { list:()=>[{id:'x',workspace:1,sticky:false},{id:'y',workspace:0,sticky:true}], activateWorkspace:async id=>calls.push(['workspace',id]),activate:async id=>calls.push(['window',id]) };
	await activateWindowListItem(windows,'x'); await activateWindowListItem(windows,'y'); await activateWindowListItem(windows,'missing');
	assert.deepEqual(calls,[['workspace',1],['window','x'],['window','y']]);
});

test('regular file tooltip reports an absent modification timestamp as Unknown', async () => {
	const icon = await newRegularFileIcon('/Desktop/file.txt', {directory:false, size:5, mtime:null, mimeType:'text/plain'}, {
		env: {}, fs: {readFile: async () => {throw Error('no MIME database');}},
		icons: {lookup: async name => ({url:name})},
	}, 48, 1, false);
	assert.match(icon.tooltip, /Last modified: Unknown$/);
});

test('special file tooltip reports an absent modification timestamp as Unknown', async () => {
	const icon = await newSpecialFileIcon('home', '/home/user', {
		fs: {stat: async () => ({directory:true, size:0, mtime:null})},
		icons: {lookup: async name => ({url:name})},
	}, 48, 1);
	assert.match(icon.tooltip, /Last modified: Unknown$/);
});

test('migration compares missing modification timestamps explicitly, preserving equal candidates', async () => {
	const workarea = {x:0, y:0, width:216, height:216};
	for (const [modern, legacy, expected] of [[null,null,'modern'], [0,null,'modern'], [null,0,'legacy'], [10,10,'modern'], [10,11,'legacy'], [null,-1,'legacy']]) {
		const files = new Map([
			['/config/xfce4/desktop/icons.screen0-216x216.rc', [modern, 'modern']],
			['/config/xfce4/desktop/icons.screen0-200x200.rc', [legacy, 'legacy']],
		]);
		const fs = {
			stat: async path => {
				if (!files.has(path)) throw Object.assign(Error('missing'), {code:'ENOENT'});
				return {directory:false, mtime:files.get(path)[0]};
			},
			readFile: async path => new TextEncoder().encode('[' + files.get(path)[1] + ']\nrow=0\ncol=0\n'),
		};
		const channel = {getCached: () => [], setProperty: async () => {}};
		const config = await tryMigrateIconPositions(fs, channel, ['/config'], 'monitor', workarea, [workarea], PositionLevel.Primary, 100);
		assert.deepEqual([...config.iconPositions.keys()], [expected], JSON.stringify([modern, legacy]));
	}
});

test('legacy migration reads XfceRc groups, locale entries and strtol semantics', async () => {
	const workarea = {x:0,y:0,width:216,height:216};
	const file = new TextEncoder().encode('row=1\ncol=0\n[localized]\nrow=0\ncol=0\nrow[fr]=1\ncol[fr_CA]=1\n[escaped]\nrow=\\ 1tail\ncol=not-a-number\n[duplicate]\nrow=0\n[duplicate]\ncol=1\n[overflow]\nrow=9223372036854775808\ncol=0\n[wrap]\nrow=4294967296\ncol=1\n[no-col]\nrow=1\n');
	const fs = {
		stat: async path => {
			if (path.startsWith('/denied/')) throw Object.assign(Error('denied'), {code:'EACCES'});
			if (!path.endsWith('icons.screen0.rc')) throw Object.assign(Error('missing'), {code:'ENOENT'});
			return {directory:false,mtime:1};
		},
		readFile: async () => file,
	};
	let migrated = [];
	const channel = {getCached: () => migrated, setProperty: async (_,ids) => {migrated=ids;}};
	const config = await tryMigrateIconPositions(fs,channel,['/denied','/config'],'m',workarea,[workarea],PositionLevel.Primary,100,'fr_CA.UTF-8');
	assert.deepEqual([...config.iconPositions].map(([id,p])=>[id,p.row,p.col]),[
		['[NULL]',1,0], ['localized',1,1], ['escaped',1,0], ['duplicate',0,1], ['wrap',0,1],
	]);
	assert.deepEqual(migrated,['m']);
	const unreadable = {...fs,readFile:async()=>{throw Object.assign(Error('denied'),{code:'EACCES'});}};
	assert.equal(await tryMigrateIconPositions(unreadable,channel,['/config'],'other',workarea,[workarea],PositionLevel.Primary,100),null);
	assert.deepEqual(migrated,['m']);
});

test('background press resets the cursor and range anchor while Control preserves selections', () => {
	const selection = new IconSelection();
	selection.setItems([{id:'a',label:'Alpha',row:0,col:0},{id:'b',label:'Bravo',row:0,col:1},{id:'c',label:'Charlie',row:0,col:2}]);
	selection.click('a',false,false);
	selection.pressBackground(true);
	assert.equal(selection.getCursor(),undefined);
	assert.deepEqual(selection.getSelectedItems(),['a']);
	selection.press('c',false,true,false);
	assert.deepEqual(selection.getSelectedItems(),['c']);
	assert.deepEqual(selection.getCursor(),{id:'c',row:0,col:2});
	selection.setItems([{id:'c',label:'Charlie',row:-1,col:-1}]);
	assert.equal(selection.getCursor(),undefined);
	assert.deepEqual(selection.getSelectedItems(),[]);
});

test('keyboard search ignores unplaced and malformed labels and traverses sparse slots', () => {
	const selection = new IconSelection();
	selection.setItems([{id:'unplaced',label:'Beta',row:-1,col:-1},{id:'invalid',label:'B\uD800',row:0,col:0},
		{id:'a',label:'Alpha',row:0,col:2},{id:'b',label:'Bravo',row:2,col:1},{id:'c',label:'Charlie',row:1,col:2}]);
	assert.equal(selection.keyboardNavigate('B'),true);
	assert.equal(selection.cursor,'b');
	selection.cancelKeyboardNavigation();
	selection.moveCursor('down',false,false);
	assert.equal(selection.cursor,'a');
	selection.moveCursor('down',false,false);
	assert.equal(selection.cursor,'c');
	selection.moveCursor('first',false,false);
	assert.equal(selection.cursor,'invalid');
	selection.moveCursor('right',true,false,2);
	assert.deepEqual(selection.getSelectedItems(),['c','a','invalid']);
});

test('rubber band grows and shrinks actual inclusive rectangles without toggling Control selections', () => {
	const selection = new IconSelection();
	selection.setItems([{id:'a',row:0,col:0},{id:'b',row:0,col:1},{id:'c',row:0,col:2},{id:'unplaced',row:-1,col:-1}]);
	const regions = new Map([
		['a',[{x:12,y:12,width:5,height:5}]],
		['b',[{x:30,y:30,width:10,height:10}]],
		['c',[{x:60,y:60,width:10,height:10}]],
		['unplaced',[{x:12,y:12,width:5,height:5}]],
	]);
	selection.selectItem('a'); selection.selectItem('c');
	assert.equal(selection.beginRubberBand(10.8,10.9,true),true);
	assert.deepEqual(selection.updateRubberBand(40,40,regions),{x:10,y:10,width:31,height:31});
	assert.deepEqual(selection.getSelectedItems(),['b','c','a']);
	assert.deepEqual(selection.updateRubberBand(20,20,regions),{x:10,y:10,width:11,height:11});
	assert.deepEqual(selection.getSelectedItems(),['c','a']);
	selection.updateRubberBand(10,10,regions);
	assert.deepEqual(selection.getSelectedItems(),['c']);
	selection.endRubberBand();
	assert.equal(selection.updateRubberBand(0,0,regions),null);
	selection.setSelectionMode('single');
	assert.equal(selection.beginRubberBand(0,0,true),false);
	assert.equal(selection.selected.size,0);
	assert.equal(rectangleIntersects({x:2,y:2,width:0,height:4},{x:0,y:0,width:10,height:10}),false);
});

test('icon drop reserves exact relative slots before searching for fallbacks', () => {
	const grid = buildGridParams(416, 416, 100);
	const dragged = [{id:'a',row:0,col:0},{id:'b',row:1,col:0},{id:'c',row:2,col:0}];
	const occupants = [...dragged, {id:'fixed',row:1,col:1}];
	const before = structuredClone(occupants);
	assert.deepEqual(planIconDrop(grid,0,occupants,dragged,{row:0,col:1},true,dragged[0]), [
		{id:'a',row:0,col:1},{id:'b',row:3,col:1},{id:'c',row:2,col:1},
	]);
	assert.deepEqual(occupants,before);
	assert.equal(planIconDrop(grid,0,occupants,dragged,{row:1,col:0},true,dragged[0]),null);
	assert.equal(planIconDrop(grid,0,occupants,dragged,{row:4,col:0},true,dragged[0]),null);
	assert.equal(planIconDrop(grid,0,occupants,[],{row:0,col:1},true),null);
});

test('icon drop preserves cross-view occupancy, gravity, and upstream unplaced destinations', () => {
	const grid = buildGridParams(316,316,100);
	const dragged = [{id:'a',row:0,col:0},{id:'b',row:0,col:1},{id:'c',row:0,col:2}];
	const occupants = [{id:'fixed',row:1,col:1},{id:'a',row:2,col:0}];
	assert.deepEqual(planIconDrop(grid,Gravity.Horizontal,occupants,dragged,{row:1,col:0},false,dragged[0]), [
		{id:'a',row:1,col:0},{id:'b',row:2,col:1},{id:'c',row:1,col:2},
	]);
	assert.deepEqual(planIconDrop(grid,0,[],dragged,{row:2,col:2},false,dragged[0]), [
		{id:'a',row:2,col:2},{id:'b',row:-1,col:-1},{id:'c',row:-1,col:-1},
	]);
	assert.deepEqual(planIconDrop(grid,0,[],[dragged[0]],{row:1,col:2},false), [{id:'a',row:1,col:1}]);
});

import { FileDragAction, selectFileDropAction } from './file-icons/drop-action.ts';

test('file drag action matches upstream filesystem, writable parent and trash rules', () => {
	const {Copy, Move, Link, Ask, Private, None} = FileDragAction;
	const actions = Copy | Move | Link | Private;
	const dest = {uri:'file:///folder',directory:true,filesystemId:'a',executable:false};
	const source = {uri:'file:///src',parentWritable:true,info:{filesystemId:'a'}};
	assert.deepEqual(selectFileDropAction(dest,[source],actions,Copy), {selected:Move,allowed:Copy|Move|Link});
	assert.equal(selectFileDropAction(dest,[source,{...source,info:{filesystemId:'b'}}],actions,Move).selected,Copy);
	assert.equal(selectFileDropAction(dest,[{...source,parentWritable:false}],actions,Move).selected,Copy);
	assert.equal(selectFileDropAction(dest,[{...source,info:null}],actions,Move).selected,Copy);
	assert.deepEqual(selectFileDropAction(dest,[{...source,uri:dest.uri}],actions,Move),{selected:None,allowed:0});
	const trash = {...dest,uri:'trash:///'};
	assert.deepEqual(selectFileDropAction(trash,[{...source,info:null}],actions,Copy),{selected:Move,allowed:Move});
	assert.deepEqual(selectFileDropAction(trash,[{...source,parentWritable:false}],actions,Move),{selected:None,allowed:0});
	assert.deepEqual(selectFileDropAction(dest,[source],actions|Ask,Move),{selected:Ask,allowed:Copy|Move|Link|Ask});
});

test('file drag action masks unsupported targets and preserves upstream fallback order', () => {
	const {Copy, Move, Link, Ask, Private, None} = FileDragAction;
	const dest = {uri:'file:///program',directory:false,executable:true};
	assert.deepEqual(selectFileDropAction(dest,[],Copy|Move|Link|Private|Ask,Move),{selected:Copy,allowed:Copy|Move|Link|Private});
	assert.equal(selectFileDropAction(dest,[],Private,Copy).selected,Private);
	assert.equal(selectFileDropAction({...dest,executable:false},[],Copy,Copy).selected,None);
	assert.equal(selectFileDropAction({...dest,executable:false,directory:true,canWrite:false},[],Copy,Copy).selected,None);
	assert.equal(selectFileDropAction(null,[],Copy,Copy).selected,None);
});

test('desktop icon name and tooltip honor guest LANGUAGE fallbacks and the C terminator', async () => {
	const entry = new TextEncoder().encode('[Desktop Entry]\nName=Base\nName[fr]=French\nComment=Base comment\nComment[fr]=French comment\n');
	const services = {
		env: {LANG:'C.UTF-8',LANGUAGE:'zz:fr'},
		fs: {readFile:async path => {if(path.endsWith('.desktop')) return entry; throw Error('missing');}},
		icons: {lookup:async name => ({url:name})},
	};
	const info = {directory:false,size:5,mtime:null,mimeType:'application/x-desktop'};
	const icon = await newRegularFileIcon('/Desktop/app.desktop',info,services,48,1,false);
	assert.equal(icon.label,'French');
	assert.match(icon.tooltip,/^French comment\nName: French\n/);
	services.env.LANGUAGE = 'zz:C:fr';
	const base = await newRegularFileIcon('/Desktop/app.desktop',info,services,48,1,false);
	assert.equal(base.label,'Base');
	assert.match(base.tooltip,/^Base comment\nName: Base\n/);
});

test('position YAML preserves the upstream guint-to-gint unplaced sentinel', () => {
	const configs = new XfdesktopIconPositionConfigs(() => {});
	const config = newPositionConfig(PositionLevel.Primary);
	const monitor = {id:'m',displayName:'Monitor',geometry:{x:0,y:0,width:640,height:480}};
	configs.assignMonitor(config,monitor);
	configs.setIconPosition(config,'/unplaced',-1,-1,0n);
	const yaml = saveIconPositions(configs.getConfigs());
	assert.match(yaml,/row: 4294967295\n      col: 4294967295/);
	const restored = new XfdesktopIconPositionConfigs(() => {});
	restored.load(loadIconPositions(yaml));
	restored.addMonitor(monitor,PositionLevel.Primary);
	assert.deepEqual(restored.lookup('/unplaced'),{monitor,row:-1,col:-1});
	assert.throws(() => loadIconPositions(yaml.replace('row: 4294967295','row: 2147483647')));
});

test('icon MIME aliases follow guest XDG precedence and canonical desktop metadata', async () => {
	const encoder = new TextEncoder();
	const files = new Map([
		['/home/user/.local/share/mime/aliases','application/x-shortcut application/x-desktop\ntext/x-example text/plain\n'],
		['/usr/share/mime/aliases','application/x-shortcut application/octet-stream\n'],
		['/usr/share/mime/application/x-desktop.xml','<mime-type><comment>Desktop configuration file</comment></mime-type>'],
		['/usr/share/mime/text/plain.xml','<mime-type><comment>Plain text</comment></mime-type>'],
		['/Desktop/shortcut','[Desktop Entry]\nName=Shortcut\nIcon=custom\nHidden=true\n'],
	]);
	const read = async path => {if(!files.has(path)) throw Error('missing'); return encoder.encode(files.get(path));};
	const dirs = ['/home/user/.local/share','/usr/share'];
	assert.equal(await contentTypeDescription('text/x-example',read,dirs),'Plain text');
	const info = {directory:false,size:1,mtime:null,mimeType:'application/x-shortcut'};
	const services = {env:{HOME:'/home/user',XDG_DATA_DIRS:'/usr/share'},fs:{readFile:read},icons:{lookup:async name=>({url:name})}};
	const icon = await newRegularFileIcon('/Desktop/shortcut',info,services,48,1,false);
	assert.equal(icon.label,'Shortcut');
	assert.equal(icon.iconName,'custom');
	assert.equal(icon.hidden,true);
	assert.match(icon.tooltip,/Type: Desktop configuration file\n/);
	assert.equal(icon.info,info);
});

test('regular and special file icons retain authoritative guest filesystem metadata', async () => {
	const stat = {directory:false,size:1,mtime:null,mimeType:'text/plain'};
	const fsInfo = {type:'guest',filesystemId:'mnt:1',totalBytes:null,freeBytes:null,availableBytes:null,capacityScope:'shared-kernel'};
	const paths = [];
	const services = {env:{},fs:{
		readFile:async()=>{throw Error('missing');},
		stat:async()=>stat,
		statfs:async path=>{paths.push(path); return fsInfo;},
	},icons:{lookup:async name=>({url:name})}};
	const regular = await newRegularFileIcon('/Desktop/file',stat,services,48,1,false);
	const home = await newSpecialFileIcon('home','/home/user',services,48,1);
	assert.equal(regular.filesystemInfo,fsInfo);
	assert.equal(home.filesystemInfo,fsInfo);
	assert.deepEqual(paths,['/Desktop/file','/home/user']);
	services.fs.statfs = async()=>{throw Error('unavailable');};
	assert.equal((await newRegularFileIcon('/Desktop/file',stat,services,48,1,false)).filesystemInfo,undefined);
	assert.equal((await newSpecialFileIcon('filesystem','/home/user',services,48,1)).filesystemInfo,undefined);
});

import { loadDesktopFileIcon } from './file-icons/xfdesktop-regular-file-icon.ts';

test('desktop custom icon resolution follows file, theme, suffix and pixmaps precedence', async () => {
	const calls = [], releases = [];
	const files = new Map([['/absolute.png',{kind:'regular',directory:false}],['/data/pixmaps/custom.png',{kind:'regular',directory:false}]]);
	const theme = new Map();
	const services = {fs:{
		stat:async path=>{calls.push(['stat',path]);if(!files.has(path)) throw Error('missing');return files.get(path);},
		openUrl:async path=>({url:'file:'+path,releaseId:path}),
		releaseUrl:id=>releases.push(id),
	},icons:{lookup:async name=>{calls.push(['theme',name]);return theme.get(name);}}};
	const absolute = await loadDesktopFileIcon('/absolute.png',services,48,1,['/data']);
	assert.equal(absolute.url,'file:/absolute.png');
	absolute.release();
	assert.deepEqual(calls,[['stat','/absolute.png']]);
	assert.deepEqual(releases,['/absolute.png']);
	calls.length=0;
	theme.set('custom.png',{url:'exact',path:'/theme/custom.png.png'});
	assert.equal((await loadDesktopFileIcon('custom.png',services,48,1,['/data'])).url,'exact');
	assert.deepEqual(calls,[['theme','custom.png']]);
	theme.delete('custom.png');
	theme.set('custom',{url:'stripped',path:'/theme/custom.svg'});
	assert.equal((await loadDesktopFileIcon('custom.png',services,48,1,['/data'])).url,'stripped');
	theme.set('custom',{url:'stripped',path:'/usr/share/pixmaps/custom.svg'});
	const pixmaps = await loadDesktopFileIcon('custom.png',services,48,1,['/data']);
	assert.equal(pixmaps.url,'file:/data/pixmaps/custom.png');
	pixmaps.release();
	assert.deepEqual(releases,['/absolute.png','/data/pixmaps/custom.png']);
});

test('desktop comment metadata does not suppress thumbnails on non-desktop files', async () => {
	const contents = new TextEncoder().encode('[Desktop Entry]\nComment=Comment\n');
	const services = {env:{},fs:{readFile:async path=>{if(path.endsWith('.desktop'))return contents;throw Error('missing');}},
		icons:{lookup:async name=>({url:name})},thumbnails:{lookup:async()=>({url:'thumbnail',releaseId:'t'}),release:()=>{}}};
	const icon = await newRegularFileIcon('/Desktop/picture.desktop',{directory:false,size:1,mtime:null,mimeType:'image/png'},services,48,1,true);
	assert.equal(icon.url,'thumbnail');
	assert.match(icon.tooltip,/^Comment\nName: picture.desktop\n/);
});
