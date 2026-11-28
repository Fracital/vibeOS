import test from 'node:test';
import assert from 'node:assert/strict';
import {inflateSync} from 'node:zlib';
import {gBuildFilename, gFilenameFromUri, gFilenameToUri, commandlineUri, screenshooterSaveScreenshot, screenshooterSaveScreenshotTo} from '../screenshooter-save.ts';
import {encodePng, encodeBmp} from '../screenshooter-encode.ts';
import {parseCssCursor, captureCursor} from '../screenshooter-cursor.ts';
import {tryGrab} from '../screenshooter-region.ts';
import {actionIdle} from '../screenshooter-actions.ts';
import {newScreenshotData} from '../main.ts';

test('g_build_filename, g_filename_from_uri and g_file_new_for_commandline_arg', () => {
	assert.equal(gBuildFilename('file:///home/user/Pictures', 'Screenshot.png'), 'file:///home/user/Pictures/Screenshot.png');
	assert.equal(gBuildFilename('file://', '/home/user/Pictures'), 'file:/home/user/Pictures');
	assert.equal(gBuildFilename('file://', '/'), 'file:/');
	assert.equal(gBuildFilename('file:///', 'x'), 'file:/x');
	assert.equal(gBuildFilename('/tmp', '', 'a'), '/tmp/a');
	assert.equal(gBuildFilename('///'), '///');
	assert.equal(gFilenameFromUri('file:/home/user/a%20b.png'), '/home/user/a b.png');
	assert.equal(gFilenameFromUri('file:///x/caf%C3%A9'), '/x/café');
	assert.equal(gFilenameFromUri('file://other/x'), null);
	assert.equal(gFilenameFromUri('file:///x%2fy'), null);
	assert.equal(gFilenameToUri('/a b/café'), 'file:///a%20b/caf%C3%A9');
	assert.equal(commandlineUri('shots/../x.png', '/home/user'), 'file:///home/user/x.png');
	assert.equal(commandlineUri('sftp://host/x.png', '/home/user'), 'sftp://host/x.png');
});
function fakeSave(overrides = {}) {
	const log = [], files = new Map([['/home/user/Pictures/old.png', new Uint8Array([1])]]);
	const owners = {'/home/user/Pictures': 'user', '/tmp': 'root'};
	const s = {
		formats: [{name: 'png', writable: true}], tmpDir: '/tmp',
		encode: async (png, type) => { if (type === 'png') return png; if (type === 'jpeg') return new Uint8Array([0xff, 0xd8]); throw Error('Image type “' + type + '” is not supported'); },
		writeFile: async (path, bytes) => { if (!(path.slice(0, path.lastIndexOf('/')) in owners)) throw Object.assign(Error('ENOENT'), {code: 'ENOENT'}); files.set(path, bytes); log.push(['write', path, bytes.length]); },
		unlink: async path => { files.delete(path); log.push(['unlink', path]); },
		exists: async path => files.has(path), directoryExists: async path => path in owners,
		ownerOf: async path => path in owners ? owners[path] : null,
		userName: 'user', chmod600: async path => log.push(['chmod', path]),
		warning: m => log.push(['warning', m]), error: async m => log.push(['error', m]),
		saveDialog: async options => { log.push(['dialog', options]); return 'file:///home/user/Pictures/chosen.png'; },
		transfer: async options => { log.push(['transfer', options.parentUri]); const m = await options.copy(); if (m) log.push(['error', m]); },
		...overrides,
	};
	return {s, log, files};
}
const png = new Uint8Array([137, 80, 78, 71]);
test('local saves, permission restriction and gdk_pixbuf_savev errors', async () => {
	let {s, log, files} = fakeSave();
	assert.equal(await screenshooterSaveScreenshotTo(png, 'file:///home/user/Pictures/a.png', s), '/home/user/Pictures/a.png');
	assert.deepEqual(log, [['write', '/home/user/Pictures/a.png', 4]]);
	({s, log, files} = fakeSave());
	assert.equal(await screenshooterSaveScreenshotTo(png, 'file:///tmp/a.jpg', s), '/tmp/a.jpg');
	assert.deepEqual(log, [['write', '/tmp/a.jpg', 0], ['chmod', '/tmp/a.jpg'], ['write', '/tmp/a.jpg', 2]]);
	({s, log, files} = fakeSave());
	assert.equal(await screenshooterSaveScreenshotTo(png, 'file:///nowhere/a.png', s), null);
	assert.deepEqual(log, [['warning', 'Failed to query file info: /nowhere/a.png'], ['error', 'Failed to open “/nowhere/a.png” for writing: No such file or directory']]);
	({s, log, files} = fakeSave({formats: [{name: 'png', writable: true}], encode: async (p, type) => { if (type !== 'png') throw Error('Image type “' + type + '” is not supported'); return p; }}));
	assert.equal(await screenshooterSaveScreenshotTo(png, 'file:///home/user/Pictures/a.bmp', s), null);
	assert.deepEqual(log, [['write', '/home/user/Pictures/a.bmp', 0], ['unlink', '/home/user/Pictures/a.bmp'], ['error', 'Image type “bmp” is not supported']]);
	assert.equal(files.has('/home/user/Pictures/a.bmp'), false);
	({s, log} = fakeSave());
	assert.equal(await screenshooterSaveScreenshotTo(png, 'file:///home/user/Pictures/a.webp', s), '/home/user/Pictures/a.webp');
	assert.equal(log[0][2], 4);
});
test('remote save goes through the Transfer dialog and fails without GVfs', async () => {
	const {s, log, files} = fakeSave();
	assert.equal(await screenshooterSaveScreenshotTo(png, 'sftp://host/shots/a.png', s), null);
	assert.deepEqual(log, [['write', '/tmp/a.png', 0], ['chmod', '/tmp/a.png'], ['write', '/tmp/a.png', 4], ['transfer', 'sftp://host/shots/'], ['error', 'Operation not supported'], ['unlink', '/tmp/a.png']]);
	assert.equal(files.has('/tmp/a.png'), false);
});
test('save dialog options and accepted URI', async () => {
	const {s, log} = fakeSave();
	assert.equal(await screenshooterSaveScreenshot(png, 'file:///home/user/Pictures', 'Screenshot.png', 'png', true, true, s), '/home/user/Pictures/chosen.png');
	assert.deepEqual(log[0][1], {title: 'Save screenshot as...', folderUri: 'file:///home/user/Pictures', currentName: 'Screenshot.png', extension: 'png', preview: true, formats: [{id: 'png', name: 'PNG File'}, {id: 'jpg', name: 'JPEG File'}, {id: 'bmp', name: 'BMP File'}]});
	const cancelled = fakeSave({saveDialog: async () => null});
	assert.equal(await screenshooterSaveScreenshot(png, 'file:///home/user/Pictures', 'S.png', 'png', true, true, cancelled.s), null);
	assert.deepEqual(cancelled.log, []);
});
test('action_idle saves, stores the directory as upstream builds it and repeats after a cancelled dialog', async () => {
	const sd = newScreenshotData();
	Object.assign(sd, {screenshot: png, action: 1, actionSpecified: false, pathIsDir: true, screenshotDir: 'file:///home/user/Pictures', title: 'Screenshot', lastExtension: 'png', timestamp: false});
	const finals = [];
	sd.finalizeCallback = v => finals.push(v);
	let save = null;
	const services = {actionsDialog: async () => -5, regionDialogShow: async () => {}, copyToClipboard: async () => {}, saveScreenshotTo: async () => null,
		saveScreenshot: async (p, dir, name) => save?.(dir, name) ?? null, defaultUri: 'file:///home/user', tempUri: 'file:///tmp', files: {exists: async () => false},
		showFileInFolder: async () => {}, openScreenshot: async () => {}, customActionExecute: async () => {}, formats: [{name: 'png', writable: true}], capture: async () => png, sleep: async () => {}};
	assert.equal(await actionIdle(sd, services), true);
	assert.deepEqual(finals, []);
	save = (dir, name) => dir.replace('file://', '') + '/' + name.replace('.png', '.jpg');
	assert.equal(await actionIdle(sd, services), false);
	assert.deepEqual([sd.screenshotDir, sd.lastExtension, finals], ['file:/home/user/Pictures', 'jpg', [true]]);
});
test('PNG is RGB unless translucent, BMP matches io-bmp.c', async () => {
	const rgba = new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 9, 8, 7, 255]);
	const deflate = async raw => new Uint8Array((await import('node:zlib')).deflateSync(raw));
	const out = await encodePng(rgba, 2, 2, deflate);
	assert.deepEqual([...out.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
	assert.equal(out[25], 2);
	const idat = out.subarray(41, 41 + new DataView(out.buffer).getUint32(33));
	assert.deepEqual([...inflateSync(idat)], [0, 255, 0, 0, 0, 255, 0, 0, 0, 0, 255, 9, 8, 7]);
	rgba[3] = 128;
	assert.equal((await encodePng(rgba, 2, 2, deflate))[25], 6);
	const bmp = encodeBmp(rgba, 2, 2), view = new DataView(bmp.buffer);
	assert.deepEqual([bmp[0], bmp[1], view.getUint32(2, true), view.getUint32(10, true), view.getUint32(34, true)], [66, 77, 70, 54, 16]);
	assert.deepEqual([...bmp.subarray(54)], [255, 0, 0, 7, 8, 9, 0, 0, 0, 0, 255, 0, 255, 0, 0, 0]);
});
test('cursor images, hotspots and the capture_cursor composite area', () => {
	assert.deepEqual(parseCssCursor('url("data:image/png;base64,AA") 15 15, text'), {url: 'data:image/png;base64,AA', density: 1, hotX: 15, hotY: 15});
	assert.deepEqual(parseCssCursor('image-set(url("x.png") 2x) 4 5, default'), {url: 'x.png', density: 2, hotX: 4, hotY: 5});
	assert.equal(parseCssCursor('default'), null);
	assert.equal(parseCssCursor('auto'), null);
	const ops = [];
	const ctx = {save() {}, restore() {}, beginPath() {}, rect: (...a) => ops.push(['rect', ...a]), clip() {}, drawImage: (...a) => ops.push(['draw', ...a.slice(1)]), set imageSmoothingEnabled(v) {}};
	const shot = {width: 200, height: 100, getContext: () => ctx};
	const cursor = {image: {}, cssWidth: 32, cssHeight: 32, hotX: 4, hotY: 4};
	assert.equal(captureCursor(shot, cursor, 2, {x: 10, y: 10, width: 100, height: 50}, {x: 20, y: 30}), true);
	assert.deepEqual(ops, [['rect', 12, 32, 64, 60], ['draw', 12, 32, 64, 64]]);
	ops.length = 0;
	assert.equal(captureCursor(shot, cursor, 2, {x: 10, y: 10, width: 100, height: 50}, {x: 500, y: 30}), false);
	assert.equal(captureCursor(shot, cursor, 1, {x: 0, y: 0, width: 200, height: 100}, {x: 199, y: 99}), true);
	assert.deepEqual(ops, [['rect', 195, 95, 1, 1], ['draw', 195, 95, 32, 32]]);
	ops.length = 0;
	assert.equal(captureCursor(shot, cursor, 1, {x: 0, y: 0, width: 200, height: 100}, {x: 1, y: 1}), true);
	assert.deepEqual(ops, [['rect', 0, 0, 32, 32], ['draw', -3, -3, 32, 32]]);
});
test('try_grab retries six times, 100 ms apart, and hands over the grab', async () => {
	const sleeps = [];
	let tries = 0;
	assert.equal(await tryGrab({grabKeyboard() { tries++; throw Error('busy'); }}, async ms => sleeps.push(ms)), null);
	assert.deepEqual([tries, sleeps], [6, [100, 100, 100, 100, 100]]);
	let released = 0;
	tries = 0;
	const host = await tryGrab({grabKeyboard() { if (++tries < 3) throw Error('busy'); return () => released++; }}, async () => {});
	assert.equal(tries, 3);
	host.grabKeyboard()();
	assert.equal(released, 1);
});
