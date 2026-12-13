const { registerHooks } = require('node:module');
const assert = require('node:assert/strict');
const { test } = require('node:test');
registerHooks({ resolve(s, c, n) { try { return n(s, c); } catch (e) { if (s.startsWith('.') && !s.endsWith('.ts')) return n(s + '.ts', c); throw e; } } });
const { GVfsMetadataStore, GVFS_META_EMBLEMS } = require('../../../gvfs/metadata.ts');
const {
	createGvfsMetadataWriter,
	readFileMetadataSettings,
	getFileEmblemNames,
	MAX_EMBLEMS_PER_FILE,
} = require('../thunar-file-metadata.ts');
const { thunarApplicationCss } = require('../thunar-application-css.ts');
const { DETAILS_HEADER_HEIGHT, detailsRowHeightForIconSize } = require('../thunar-details-view.view.ts');
const {
	parseDropUriList,
	formatDropUriList,
	resolveDropAction,
} = require('../thunar-dnd.ts');
const { DragAction } = require('../thunar-file.ts');

test('GVfs metadata writer persists, reads, and clears file metadata keys and emblems', async () => {
	const store = new GVfsMetadataStore({ storage: null });
	const writer = createGvfsMetadataWriter(store);
	const uri = 'file:///home/user/Documents';

	await writer.set(uri, 'thunar-view-type', 'ThunarDetailsView');
	await writer.set(uri, 'emblems', 'emblem-favorite, emblem-important');

	const settings = readFileMetadataSettings(uri, store);
	assert.equal(settings['thunar-view-type'], 'ThunarDetailsView');
	assert.deepEqual(store.getMetadata(uri, GVFS_META_EMBLEMS), ['emblem-favorite', 'emblem-important']);

	await writer.set(uri, 'thunar-view-type', null);
	assert.equal(readFileMetadataSettings(uri, store)['thunar-view-type'], undefined);
});

test('getFileEmblemNames merges intrinsic and GVfs emblems, deduplicating and capping at 4', () => {
	const store = new GVfsMetadataStore({ storage: null });
	const uri = 'file:///home/user/link.txt';
	store.setMetadata(uri, GVFS_META_EMBLEMS, [
		'emblem-readonly',
		'emblem-favorite',
		'emblem-important',
		'emblem-new',
		'emblem-urgent',
	]);
	const fakeFile = {
		uri,
		getEmblemNames: () => ['emblem-readonly', 'emblem-symbolic-link'],
	};
	const emblems = getFileEmblemNames(fakeFile, 1000, [1000], store);
	assert.equal(emblems.length, MAX_EMBLEMS_PER_FILE);
	assert.deepEqual(emblems, [
		'emblem-readonly',
		'emblem-symbolic-link',
		'emblem-favorite',
		'emblem-important',
	]);
});

test('GTK3 menubar/toolbar/statusbar/entry and Details header/row metrics are present and scoped', () => {
	assert.equal(DETAILS_HEADER_HEIGHT, 24);
	assert.equal(detailsRowHeightForIconSize(16), 22);
	assert.equal(detailsRowHeightForIconSize(24), 30);
	assert.equal(detailsRowHeightForIconSize(32), 38);

	assert.match(thunarApplicationCss, /\.thunar \.g-menubar:not\(\[hidden\]\)/);
	assert.match(thunarApplicationCss, /\.thunar \.g-statusbar:not\(\[hidden\]\)/);
	assert.match(thunarApplicationCss, /\.thunar \.standard-view \.g-treeview thead th\.g-button/);
	assert.match(thunarApplicationCss, /\.thunar \.standard-view \.g-treeview tbody tr\.g-row/);
	assert.match(thunarApplicationCss, /\.thunar \.thunar-emblem-icon/);
	assert.ok(thunarApplicationCss.trim().split('\n').every((rule) => rule.startsWith('.thunar ')));
});

test('DnD controller parses URI lists and resolves GTK/Thunar drag modifier actions', () => {
	const uris = ['file:///home/user/a.txt', 'file:///home/user/b%20c.txt'];
	const serialized = formatDropUriList(uris);
	assert.equal(serialized, 'file:///home/user/a.txt\r\nfile:///home/user/b%20c.txt');
	assert.deepEqual(
		parseDropUriList(`# comment\r\n${serialized}\r\nfile:///home/user/a.txt\r\n`),
		uris,
	);

	assert.deepEqual(resolveDropAction({}), { action: 'move', gdkAction: DragAction.Move });
	assert.deepEqual(resolveDropAction({}, false), { action: 'copy', gdkAction: DragAction.Copy });
	assert.deepEqual(resolveDropAction({ ctrlKey: true }), { action: 'copy', gdkAction: DragAction.Copy });
	assert.deepEqual(resolveDropAction({ ctrlKey: true, shiftKey: true }), { action: 'link', gdkAction: DragAction.Link });
});
