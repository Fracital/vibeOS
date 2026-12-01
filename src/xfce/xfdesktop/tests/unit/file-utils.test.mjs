import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
	XfdesktopFileUtils, XfdesktopDBusProxy, ContentTypeHierarchy, FileOperationError, GIOError,
	parseKeyFile, keyFileString, createDesktopFile, captureDesktopItemEditor, desktopItemEditorArguments, markupEscapeText, themedIconNames,
	promptForTemplateFileName, promptForNewFolderName, resolveThemedIcon,
} from '../../file-utils.ts';
import { XfceFilenameInput, checkFilename, sensitiseWidget, desensitiseWidget } from '../../filename-input.ts';

// test-models.sh copies only the .mjs into its output tree and runs from
// the repository root, so the fixture is read from the source tree.
const glib = JSON.parse(readFileSync('src/xfce/xfdesktop/tests/unit/fixtures/file-utils-glib.json', 'utf8'));
const dbusError = (name, message = name) => Object.assign(Error(message), { name });
const flush = () => new Promise(resolve => setImmediate(resolve));

// A session bus double: owners maps well-known names to unique names,
// start answers StartServiceByName, and reply handles method calls.
function sessionBus({ owners = {}, start = () => [1], reply = () => [], subscriptions = [] } = {}) {
	const calls = [];
	const bus = {
		calls,
		call: async (destination, path, iface, method, signature, args) => {
			calls.push([destination, path, iface, method, signature, args]);
			if (destination === 'org.freedesktop.DBus' && method === 'StartServiceByName') return start(args[0]);
			if (destination === 'org.freedesktop.DBus' && method === 'GetNameOwner') {
				if (owners[args[0]] === undefined) throw dbusError('org.freedesktop.DBus.Error.NameHasNoOwner', 'Could not get owner of name');
				return [owners[args[0]]];
			}
			if (iface === 'org.freedesktop.DBus.Properties' && method === 'GetAll') throw dbusError('org.freedesktop.DBus.Error.UnknownMethod');
			return reply(method, args, destination);
		},
		subscribe: (match, callback) => { const entry = { match, callback }; subscriptions.push(entry); return () => { subscriptions.splice(subscriptions.indexOf(entry), 1); }; },
	};
	return bus;
}

const thunar = { 'org.xfce.FileManager': ':1.7', 'org.freedesktop.FileManager1': ':1.7' };
const service = 'This feature requires a file manager service to be present (such as the one supplied by Thunar).';
const trashService = 'This feature requires a trash service to be present (such as the one supplied by Thunar).';

test('dbus_init builds the three GDBus proxies with GLib async init messages in order', async () => {
	const subscriptions = [];
	const bus = sessionBus({ owners: thunar, subscriptions });
	const utils = new XfdesktopFileUtils(bus, { spawn: async () => 0 }, 'Broadway');
	assert.equal(await utils.init(), true);
	// gdbusproxy.c: StartServiceByName (su), GetNameOwner (s), then GetAll (s) at the owner
	for (const [name, iface] of [['org.xfce.FileManager', 'org.xfce.Trash'], ['org.xfce.FileManager', 'org.xfce.FileManager'], ['org.freedesktop.FileManager1', 'org.freedesktop.FileManager1']]) {
		const path = name === 'org.freedesktop.FileManager1' ? '/org/freedesktop/FileManager1' : '/org/xfce/FileManager';
		assert.ok(bus.calls.some(call => call[3] === 'GetAll' && call[0] === ':1.7' && call[1] === path && call[4] === 's' && call[5][0] === iface));
	}
	assert.deepEqual(bus.calls.filter(call => call[3] === 'StartServiceByName').map(call => [call[0], call[1], call[2], call[4], call[5]]), [
		['org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'su', ['org.xfce.FileManager', 0]],
		['org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'su', ['org.xfce.FileManager', 0]],
		['org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'su', ['org.freedesktop.FileManager1', 0]],
	]);
	// the three proxies start together, each keeping GLib's step order
	assert.deepEqual(bus.calls.slice(0, 3).map(call => call[3]), ['StartServiceByName', 'StartServiceByName', 'StartServiceByName']);
	assert.deepEqual(bus.calls.slice(3, 6).map(call => call[3]), ['GetNameOwner', 'GetNameOwner', 'GetNameOwner']);
	assert.deepEqual(bus.calls.slice(6).map(call => call[3]), ['GetAll', 'GetAll', 'GetAll']);
	assert.equal(subscriptions.length, 3);
	assert.deepEqual(subscriptions[0].match, { sender: 'org.freedesktop.DBus', path: '/org/freedesktop/DBus', interfaceName: 'org.freedesktop.DBus', member: 'NameOwnerChanged' });
	utils.cleanup();
	assert.equal(subscriptions.length, 0);
});

test('proxy init failure modes follow async_init_start_service_by_name_cb', async () => {
	const build = async start => {
		const bus = sessionBus({ owners: {}, start });
		const proxy = new XfdesktopDBusProxy(bus, 'org.xfce.FileManager', '/org/xfce/FileManager', 'org.xfce.FileManager');
		try { await proxy.init(); return { ok: true, proxy, bus }; }
		catch (error) { return { ok: false, error, bus }; }
	};
	// ServiceUnknown and a masked unit continue to GetNameOwner; no owner is not an error
	for (const name of ['org.freedesktop.DBus.Error.ServiceUnknown', 'org.freedesktop.systemd1.Masked']) {
		const result = await build(() => { throw dbusError(name); });
		assert.equal(result.ok, true);
		assert.equal(result.proxy.nameOwner, null);
		assert.deepEqual(result.bus.calls.map(call => call[3]), ['StartServiceByName', 'GetNameOwner']);
	}
	const failed = await build(() => { throw dbusError('org.freedesktop.DBus.Error.Spawn.ChildExited', 'Process exited'); });
	assert.equal(failed.ok, false);
	assert.equal(failed.error.message, 'Error calling StartServiceByName for org.xfce.FileManager: Process exited');
	assert.deepEqual(failed.bus.calls.map(call => call[3]), ['StartServiceByName']);
	const unexpected = await build(() => [3]);
	assert.equal(unexpected.error.message, 'Unexpected reply 3 from StartServiceByName("org.xfce.FileManager") method');
	for (const result of [1, 2]) assert.equal((await build(() => [result])).ok, true);
});

test('calls go to the unique owner once known and to the well-known name otherwise', async () => {
	const subscriptions = [];
	const bus = sessionBus({ owners: { 'org.xfce.FileManager': ':1.4' }, subscriptions });
	const proxy = new XfdesktopDBusProxy(bus, 'org.xfce.FileManager', '/org/xfce/FileManager', 'org.xfce.FileManager');
	await proxy.init();
	await proxy.call('RenameFile', 'sss', ['file:///a', '', '_TIME1']);
	assert.equal(bus.calls.at(-1)[0], ':1.4');
	subscriptions[0].callback({ args: ['org.xfce.FileManager', ':1.4', ''] });
	await proxy.call('RenameFile', 'sss', ['file:///a', '', '_TIME1']);
	assert.equal(bus.calls.at(-1)[0], 'org.xfce.FileManager');
	// a new owner is used after its GetAll finishes, as on_name_owner_changed_get_all_cb
	subscriptions[0].callback({ args: ['org.xfce.FileManager', '', ':1.9'] });
	await flush();
	await proxy.call('RenameFile', 'sss', ['file:///a', '', '_TIME1']);
	assert.equal(bus.calls.at(-1)[0], ':1.9');
	// another name's signal is ignored (arg0 match)
	subscriptions[0].callback({ args: ['org.other', ':1.9', ''] });
	assert.equal(proxy.nameOwner, ':1.9');
});

// What each C entry point passes to its gdbus-codegen call, from
// xfdesktop-*-proxy.c g_variant_new formats and the argument order of
// xfdesktop-file-utils.c. display_name is gdk_display_get_name ("Broadway").
const expectedMessages = [
	['renameFile', u => u.renameFile('/Desktop/a b', 42, 'm1'), ['org.xfce.FileManager', 'RenameFile', 'sss', ['file:///Desktop/a%20b', 'Broadway', '_TIME42']]],
	['unlinkFiles', u => u.unlinkFiles(['/Desktop/a', '/Desktop/b'], 42, 'm1'), ['org.xfce.FileManager', 'UnlinkFiles', 'sasss', ['', ['file:///Desktop/a', 'file:///Desktop/b'], 'Broadway', '_TIME42']]],
	['trashFiles', u => u.trashFiles(['/Desktop/a'], 42, 'm1'), ['org.xfce.Trash', 'MoveToTrash', 'asss', [['file:///Desktop/a'], 'Broadway', '_TIME42']]],
	['emptyTrash', u => u.emptyTrash(42, 'm1'), ['org.xfce.Trash', 'EmptyTrash', 'ss', ['Broadway', '_TIME42']]],
	['showPropertiesDialog one', u => u.showPropertiesDialog(['/Desktop/a'], 42, 'm1'), ['org.xfce.FileManager', 'DisplayFileProperties', 'sss', ['file:///Desktop/a', 'Broadway', '_TIME42']]],
	['showPropertiesDialog many', u => u.showPropertiesDialog(['/Desktop/a', '/Desktop/b'], 42, 'm1'), ['org.freedesktop.FileManager1', 'ShowItemProperties', 'ass', [['file:///Desktop/a', 'file:///Desktop/b'], '_TIME42']]],
	['launch', u => u.launch('/Desktop/a', 42, 'm1'), ['org.xfce.FileManager', 'LaunchFiles', 'sasss', ['/Desktop', ['file:///Desktop/a'], 'Broadway', '_TIME42']]],
	['execute', u => u.execute('/Desktop/run.sh', '/Desktop', ['/tmp/x'], 42), ['org.xfce.FileManager', 'Execute', 'ssasss', ['file:///Desktop', 'file:///Desktop/run.sh', ['file:///tmp/x'], 'Broadway', '_TIME42']]],
	['execute fallback cwd', u => u.execute('/Desktop/run.sh', null, [], 42, '/opt/app'), ['org.xfce.FileManager', 'Execute', 'ssasss', ['/opt/app', 'file:///Desktop/run.sh', [], 'Broadway', '_TIME42']]],
	['displayAppChooserDialog', u => u.displayAppChooserDialog('/Desktop/a', true, 42, true, 'm1'), ['org.xfce.FileManager', 'DisplayApplicationChooserDialog', 'sbbss', ['file:///Desktop/a', true, true, 'Broadway', '_TIME42']]],
	['transfer move', u => u.transferFiles('move', ['/Desktop/a'], ['/t'], 42), ['org.xfce.FileManager', 'MoveInto', 'sassss', ['', ['file:///Desktop/a'], 'file:///t', 'Broadway', '_TIME42']]],
	['transfer copy', u => u.transferFiles('copy', ['/Desktop/a'], ['/t/a'], 42), ['org.xfce.FileManager', 'CopyTo', 'sasasss', ['', ['file:///Desktop/a'], ['file:///t/a'], 'Broadway', '_TIME42']]],
	['transfer link', u => u.transferFiles('link', ['/Desktop/a'], ['/t'], 42), ['org.xfce.FileManager', 'LinkInto', 'sassss', ['', ['file:///Desktop/a'], 'file:///t', 'Broadway', '_TIME42']]],
	['openFolders', u => u.openFolders(['/Desktop/d'], 42), ['org.freedesktop.FileManager1', 'ShowFolders', 'ass', [['file:///Desktop/d'], '_TIME42']]],
];

test('every entry point emits the D-Bus message the C code builds', async () => {
	for (const [label, run, [iface, method, signature, values]] of expectedMessages) {
		const bus = sessionBus({ owners: thunar });
		const utils = new XfdesktopFileUtils(bus, { spawn: async () => 0 }, 'Broadway');
		await utils.init();
		const before = bus.calls.length;
		await run(utils);
		const sent = bus.calls.slice(before);
		assert.equal(sent.length, 1, label);
		const path = iface === 'org.freedesktop.FileManager1' ? '/org/freedesktop/FileManager1' : '/org/xfce/FileManager';
		assert.deepEqual(sent[0], [':1.7', path, iface, method, signature, values], label);
	}
});

test('dispatch sets GDK_WATCH on the parent window and unsets it before the reply', async () => {
	const events = [];
	let release;
	const bus = sessionBus({ owners: thunar, reply: method => { events.push(['dispatch', method]); return new Promise(resolve => { release = () => resolve([]); }); } });
	const utils = new XfdesktopFileUtils(bus, { spawn: async () => 0 }, 'Broadway', (monitor, busy) => events.push([monitor, busy]));
	await utils.init();
	for (const run of [u => u.renameFile('/a', 1, 'm2'), u => u.unlinkFiles(['/a'], 1, 'm2'), u => u.trashFiles(['/a'], 1, 'm2'), u => u.emptyTrash(1, 'm2'),
		u => u.showPropertiesDialog(['/a'], 1, 'm2'), u => u.showPropertiesDialog(['/a', '/b'], 1, 'm2'), u => u.launch('/a', 1, 'm2'), u => u.displayAppChooserDialog('/a', true, 1, false, 'm2')]) {
		events.length = 0;
		const pending = run(utils);
		assert.deepEqual(events.map(event => event[0] === 'dispatch' ? 'dispatch' : event), [['m2', true], 'dispatch', ['m2', false]]);
		release();
		await pending;
	}
	// execute and transfer_files set no cursor; no parent window means none either
	events.length = 0;
	const pending = utils.renameFile('/a', 1);
	assert.deepEqual(events.map(event => event[0]), ['dispatch']);
	release();
	await pending;
	// a synchronous transport throw still unsets the cursor
	const throwing = { call: (...args) => args[3] === 'RenameFile' ? (() => { throw Error('closed'); })() : bus.call(...args), subscribe: bus.subscribe };
	const utils2 = new XfdesktopFileUtils(throwing, { spawn: async () => 0 }, 'Broadway', (monitor, busy) => events.push([monitor, busy]));
	await utils2.init();
	events.length = 0;
	await assert.rejects(utils2.renameFile('/a', 1, 'm3'), /closed/);
	assert.deepEqual(events, [['m3', true], ['m3', false]]);
});

test('absent proxies report the operation-specific xfce_message_dialog text', async () => {
	const bus = sessionBus({ start: () => { throw dbusError('org.freedesktop.DBus.Error.AccessDenied'); } });
	const opens = [];
	const utils = new XfdesktopFileUtils(bus, { spawn: async argv => opens.push(argv) }, 'Broadway');
	await utils.init();
	const expect = async (promise, title, primary, secondary = service) => assert.rejects(promise, e => e instanceof FileOperationError
		&& e.title === title && e.primary === primary && e.secondary === secondary);
	await expect(utils.renameFile('/a', 1), 'Rename Error', 'The file could not be renamed');
	await expect(utils.bulkRename('/Desktop', ['/Desktop/a'], 1), 'Rename Error', 'The files could not be renamed');
	await expect(utils.unlinkFiles(['/a'], 1), 'Delete Error', 'The selected files could not be deleted');
	await expect(utils.trashFiles(['/a'], 1), 'Trash Error', 'The selected files could not be moved to the trash', trashService);
	await expect(utils.emptyTrash(1), 'Trash Error', 'Could not empty the trash', trashService);
	await expect(utils.showPropertiesDialog(['/a'], 1), 'File Properties Error', 'The file properties dialog could not be opened');
	await expect(utils.launch('/a', 1), 'Launch Error', 'The file could not be opened');
	await expect(utils.execute('/D/a&b', null, [], 1), 'Launch Error', 'Failed to run "a&amp;b"');
	await expect(utils.displayAppChooserDialog('/a', true, 1), 'Launch Error', 'The application chooser could not be opened');
	await expect(utils.transferFiles('copy', ['/a'], ['/t/a'], 1), 'Transfer Error', 'The file transfer could not be performed');
	assert.deepEqual(bus.calls.filter(call => call[0] !== 'org.freedesktop.DBus'), []);
	await utils.openFolders(['/Desktop', '/Other'], 5);
	assert.deepEqual(opens, [['/usr/bin/xfce4-mime-helper', '--launch', 'FileManager', 'file:///Desktop'], ['/usr/bin/xfce4-mime-helper', '--launch', 'FileManager', 'file:///Other']]);
});

test('async errors: local timeouts are silent, every other error is the generic dialog', async () => {
	let failure;
	const bus = sessionBus({ owners: thunar, reply: () => { throw failure; } });
	const utils = new XfdesktopFileUtils(bus, { spawn: async () => 0 }, '');
	await utils.init();
	failure = Error('Permission denied');
	await assert.rejects(utils.renameFile('/a', 1), e => e.title === 'Error' && e.primary === 'The requested operation could not be completed' && e.secondary === 'Permission denied');
	failure = Error('D-Bus call timed out: RenameFile');
	await utils.renameFile('/a', 1);
	failure = dbusError('org.freedesktop.DBus.Error.NoReply', 'No reply');
	await assert.rejects(utils.renameFile('/a', 1), FileOperationError);
	// execute_finished_cb and transfer_files_cb report timeouts too
	failure = Error('D-Bus call timed out: Execute');
	await assert.rejects(utils.execute('/Desktop/test file', '/Desktop', [], 7), e => e.title === 'Launch Error'
		&& e.primary === 'Failed to run "test%20file"' && e.secondary === 'D-Bus call timed out: Execute');
	await assert.rejects(utils.transferFiles('move', ['/a'], ['/t'], 7), e => e.title === 'Transfer Error' && e.secondary === 'D-Bus call timed out: Execute');
	// show_folders_finished: fallback first; the original error only if it fails
	failure = Error('ShowFolders failed');
	const spawned = [];
	const fallback = new XfdesktopFileUtils(bus, { spawn: async argv => { spawned.push(argv); throw Error('no xfce4-mime-helper'); } }, '');
	await fallback.init();
	await assert.rejects(fallback.openFolders(['/d'], 1), e => e.title === 'Launch Error' && e.primary === 'The folder could not be opened' && e.secondary === 'ShowFolders failed');
	assert.equal(spawned.length, 1);
});

test('open_folders_fallback reports each failing URI when a report sink is given', async () => {
	const reported = [];
	const bus = sessionBus({ start: () => { throw dbusError('org.freedesktop.DBus.Error.AccessDenied'); } });
	const utils = new XfdesktopFileUtils(bus, { spawn: async argv => { throw Error('cannot open ' + argv[3]); } }, '', undefined, { reportError: e => reported.push(e.secondary) });
	await utils.init();
	await utils.openFolders(['/a', '/b'], 1);
	assert.deepEqual(reported, ['cannot open file:///a', 'cannot open file:///b']);
});

test('dbus_cleanup reference counts and drops the proxies on the last cleanup', async () => {
	const bus = sessionBus({ owners: thunar });
	const utils = new XfdesktopFileUtils(bus, { spawn: async () => 0 }, '');
	await utils.init();
	await utils.init();
	assert.equal(bus.calls.filter(call => call[3] === 'StartServiceByName').length, 3);
	utils.cleanup();
	assert.equal(utils.peekProxy('org.xfce.FileManager'), true);
	utils.cleanup();
	utils.cleanup();
	assert.equal(utils.peekProxy('org.xfce.FileManager'), false);
	assert.equal(utils.peekProxy('org.xfce.Trash'), false);
	assert.equal(utils.peekProxy('org.freedesktop.FileManager1'), false);
});

test('show_properties_dialog prefers FileManager1 for several files or without the Xfce proxy', async () => {
	const bus = sessionBus({ owners: { 'org.freedesktop.FileManager1': ':1.3' }, start: name => { if (name === 'org.xfce.FileManager') throw dbusError('x.Failed'); return [2]; } });
	const utils = new XfdesktopFileUtils(bus, { spawn: async () => 0 }, 'Broadway');
	await utils.init();
	await utils.showPropertiesDialog(['/a'], 3);
	assert.deepEqual(bus.calls.at(-1), [':1.3', '/org/freedesktop/FileManager1', 'org.freedesktop.FileManager1', 'ShowItemProperties', 'ass', [['file:///a'], '_TIME3']]);
});

test('app_info_launch changes the working directory for the launch and restores it', async () => {
	const launched = [];
	const dirs = new Set(['/Desktop', '/home/u']);
	const fs = { stat: async path => { if (!dirs.has(path)) throw Error('ENOENT'); return { directory: true }; } };
	const utils = new XfdesktopFileUtils({ call: async () => [] }, { spawn: async () => 0, launch: async (entry, options) => launched.push([entry.pathDirectory, options]) }, '', undefined, { fs, workingDirectory: '/home/u' });
	const entry = { id: 'a.desktop', path: '/a.desktop', name: 'A', categories: [], keywords: [] };
	assert.equal(await utils.appInfoLaunch(entry, '/Desktop', ['/Desktop/x y']), true);
	assert.deepEqual(launched[0], ['/Desktop', { files: ['/Desktop/x y'], uris: ['file:///Desktop/x%20y'] }]);
	// restored, so a launch without a working directory inherits /home/u
	await utils.appInfoLaunch(entry, null, ['/Desktop/x']);
	assert.equal(launched[1][0], '/home/u');
	// chdir failure keeps the current directory
	await utils.appInfoLaunch(entry, '/missing', ['/Desktop/x']);
	assert.equal(launched[2][0], '/home/u');
	assert.equal(await utils.appInfoLaunch(entry, null, []), false);
	await assert.rejects(new XfdesktopFileUtils({ call: async () => [] }, { spawn: async () => 0, launch: async () => { throw Error('exec failed'); } }, '').appInfoLaunch(entry, null, ['/x']), /exec failed/);
});

test('bulk_rename never calls D-Bus without HAVE_THUNARX', async () => {
	const bus = sessionBus({ owners: thunar });
	const utils = new XfdesktopFileUtils(bus, { spawn: async () => 0 }, '');
	await utils.init();
	const count = bus.calls.length;
	await assert.rejects(utils.bulkRename(), e => e.title === 'Rename Error' && e.primary === 'The files could not be renamed');
	assert.equal(bus.calls.length, count);
});

test('content type icons match GLib g_content_type_get_icon over the guest MIME database', () => {
	const hierarchy = new ContentTypeHierarchy('', '', glib.mimeIcons, glib.mimeGenericIcons);
	let compared = 0;
	for (const [type, names] of Object.entries(glib.contentTypeIcons)) {
		assert.deepEqual(hierarchy.getIcon(type), names, type);
		compared++;
	}
	assert.ok(compared > 1000);
});

test('ContentTypeHierarchy.loadIcons reads the guest icon lists', async () => {
	const reads = [];
	const hierarchy = await new ContentTypeHierarchy().loadIcons(async path => {
		reads.push(path);
		if (path.endsWith('/generic-icons')) return new TextEncoder().encode('# c\ntext/x-foo:text-x-script\n');
		return new TextEncoder().encode('text/x-foo:foo-icon\n');
	});
	assert.deepEqual(reads.sort(), ['/usr/share/mime/generic-icons', '/usr/share/mime/icons']);
	assert.deepEqual(hierarchy.getIcon('text/x-foo'), ['foo-icon', 'text-x-foo', 'text-x-script', 'foo-icon-symbolic', 'text-x-foo-symbolic', 'text-x-script-symbolic']);
});

test('themed icon names follow g_themed_icon_update_names', () => {
	// "b" is kept beside "b-symbolic": the duplicate check compares stripped names to the list
	assert.deepEqual(themedIconNames(['a', 'b-symbolic', 'a', 'b']), ['a', 'b-symbolic', 'b', 'a-symbolic']);
	assert.deepEqual(themedIconNames(['x-y', 'x-y']), ['x-y', 'x-y-symbolic']);
});

test('markup escaping and GFile children match GLib', async () => {
	for (const [input, output] of Object.entries(glib.markup)) assert.equal(markupEscapeText(input), output, JSON.stringify(input));
	const host = { exists: async () => false, stat: async () => ({}), contentTypes: new ContentTypeHierarchy(), showEditableFileCreateDialog: async () => null };
	for (const [child, path] of Object.entries(glib.child)) {
		assert.equal(await promptForNewFolderName('/home/user/Desktop', undefined, { ...host, showEditableFileCreateDialog: async () => child }), path, child);
	}
});

test('prompt_for_template_file_name and prompt_for_new_folder_name build the C dialog request', async () => {
	const requests = [];
	const existing = new Set(['/D/New Folder', '/D/New Empty File', '/D/letter.txt', '/D/letter 1.txt']);
	const contentTypes = new ContentTypeHierarchy('', '', '', 'text/plain:text-x-generic\ninode/directory:folder\n');
	const host = (answer, stat = async () => ({ mimeType: 'application/vnd.oasis.opendocument.text' })) => ({
		exists: async path => existing.has(path), stat, contentTypes,
		showEditableFileCreateDialog: async request => { requests.push(request); return answer; },
	});
	assert.equal(await promptForNewFolderName('/D', 'm1', host('Pics')), '/D/Pics');
	assert.deepEqual(requests.at(-1), { title: 'Create New Folder', icon: ['inode-directory', 'folder', 'inode-directory-symbolic', 'folder-symbolic'], prompt: 'Enter the name:', prefill: 'New Folder 1', parent: 'm1', errorPrimaryText: 'Could not create a new folder' });
	assert.equal(await promptForTemplateFileName('/D', null, 'm1', host(null)), null);
	assert.deepEqual(requests.at(-1), { title: 'Create Document from template "New Empty File 1"', icon: ['text-plain', 'text-x-generic', 'text-plain-symbolic', 'text-x-generic-symbolic'], prompt: 'Enter the name:', prefill: 'New Empty File 1', parent: 'm1', errorPrimaryText: 'Could not create a new file' });
	assert.equal(await promptForTemplateFileName('/D', '/T/letter.txt', undefined, host('mine.txt')), '/D/mine.txt');
	assert.equal(requests.at(-1).prefill, 'letter 2.txt');
	assert.equal(requests.at(-1).title, 'Create Document from template "letter 2.txt"');
	assert.deepEqual(requests.at(-1).icon.slice(0, 2), ['application-vnd.oasis.opendocument.text', 'application-x-generic']);
	// g_file_query_info failure falls back to the text/plain icon
	await promptForTemplateFileName('/D', '/T/gone', undefined, host(null, async () => { throw Error('ENOENT'); }));
	assert.equal(requests.at(-1).icon[0], 'text-plain');
});

test('resolveThemedIcon takes the first name the theme has', async () => {
	const icons = { lookup: async name => name === 'text-x-generic' ? { url: 'icon:generic' } : undefined };
	assert.equal(await resolveThemedIcon(icons, ['text-plain', 'text-x-generic']), 'icon:generic');
	assert.equal(await resolveThemedIcon(icons, ['nothing']), undefined);
});

test('create_desktop_file stdout handling: EOF, LF trimming, C-string NUL, cancellation and errors', async () => {
	const argv = desktopItemEditorArguments('/Desktop', 'Application');
	const run = async (stdout, signal) => {
		const results = [];
		await createDesktopFile({ spawnCapture: async () => ({ stdout: typeof stdout === 'string' ? new TextEncoder().encode(stdout) : stdout, stderr: new Uint8Array(), status: 0 }) },
			argv, signal, (file, error) => results.push([file, error && [error.code, error.message]]));
		return results;
	};
	assert.deepEqual(await run('file:///Desktop/a.desktop\n\n'), [['file:///Desktop/a.desktop', null]]);
	assert.deepEqual(await run('\n\n'), [[null, ['G_IO_ERROR_CANCELLED', 'User cancelled dialog']]]);
	assert.deepEqual(await run(''), [[null, ['G_IO_ERROR_CANCELLED', 'User cancelled dialog']]]);
	// g_str_has_suffix stops at an embedded NUL
	assert.deepEqual(await run(Uint8Array.of(97, 10, 0, 98)), [['a', null]]);
	assert.deepEqual(await run(Uint8Array.of(0)), [['', null]]);
	const controller = new AbortController();
	controller.abort();
	assert.deepEqual(await run('file:///x', controller.signal), [[null, ['G_IO_ERROR_CANCELLED', 'Operation was cancelled']]]);
	const spawnError = [];
	await createDesktopFile({ spawnCapture: async () => { throw Error('Failed to execute child process'); } }, argv, undefined, (file, error) => spawnError.push([file, error.message]));
	assert.deepEqual(spawnError, [[null, 'Failed to execute child process']]);
	// without a callback there is no stdout pipe
	const spawned = [];
	await createDesktopFile({ spawnCapture: async () => assert.fail('no capture'), spawn: async args => { spawned.push(args); return 1; } }, argv, undefined, null);
	assert.deepEqual(spawned, [argv]);
	// desktop_file_created: cancellation is silent, other errors are the Launch Error dialog
	assert.equal(await captureDesktopItemEditor({ spawnCapture: async () => ({ stdout: new Uint8Array(), stderr: new Uint8Array(), status: 0 }) }, argv), undefined);
	await assert.rejects(captureDesktopItemEditor({ spawnCapture: async () => { throw Error('missing'); } }, argv), e => e.title === 'Launch Error' && e.secondary === 'missing');
	assert.ok(new GIOError('G_IO_ERROR_FAILED', 'x') instanceof Error);
});

// FilenameInputEntry double recording every GtkEntry call
function fakeEntry() {
	const state = { text: '', icon: null, tooltip: null, classes: new Set(), activates: null, changed: [], keys: [] };
	const entry = {
		state,
		getText: () => state.text,
		setText: text => { if (text === state.text) return; state.text = text; for (const cb of state.changed) cb(); },
		setIconFromIconName: (_position, name) => { state.icon = name; },
		addCssClass: name => state.classes.add(name),
		removeCssClass: name => state.classes.delete(name),
		setActivatesDefault: value => { state.activates = value; },
		connectChanged: cb => state.changed.push(cb),
		connectKeyPress: cb => state.keys.push(cb),
		setInputTooltipText: text => { state.tooltip = text; },
	};
	return entry;
}

function fakeTimers() {
	const pending = new Map();
	let id = 0;
	return {
		pending,
		setTimeout: (cb, ms) => { pending.set(++id, [cb, ms]); return id; },
		clearTimeout: key => pending.delete(key),
		fire: () => { for (const [key, [cb]] of [...pending]) { pending.delete(key); cb(); } },
	};
}

test('XfceFilenameInput: construction, check, signals, styles and sensitivity', () => {
	const entry = fakeEntry();
	const signals = [];
	const input = new XfceFilenameInput(entry, { 'original-filename': 'New Folder 1' }, fakeTimers());
	// set_property's gtk_entry_set_text ran entry_changed before anyone connected
	assert.equal(entry.state.activates, true);
	const button = { sensitive: null, setSensitive(value) { this.sensitive = value; } };
	input.connect('text-invalid', () => { signals.push('invalid'); desensitiseWidget(button); });
	input.connect('text-valid', () => { signals.push('valid'); sensitiseWidget(button); });
	input.check();
	assert.deepEqual(signals, ['valid']);
	assert.equal(button.sensitive, true);
	entry.setText('');
	assert.deepEqual([signals.at(-1), entry.state.icon, entry.state.tooltip, entry.state.classes.has('error'), entry.state.activates, button.sensitive], ['invalid', null, null, true, false, false]);
	entry.setText('a/b');
	assert.deepEqual([entry.state.icon, entry.state.tooltip], ['dialog-error', 'Directory separator illegal in filename']);
	entry.setText('ok');
	assert.deepEqual([entry.state.icon, entry.state.classes.has('error'), button.sensitive], [null, false, true]);
	assert.equal(input.getText(), 'ok');
});

test('XfceFilenameInput: whitespace warning timer, max length and ctrl+z undo', () => {
	const entry = fakeEntry();
	const timers = fakeTimers();
	const input = new XfceFilenameInput(entry, { 'original-filename': 'orig', 'max-text-length': 3 }, timers);
	// original-filename is applied while max-text-length is still -1
	assert.equal(entry.state.tooltip, null);
	entry.setText('abcd');
	assert.equal(entry.state.tooltip, 'Filename is too long');
	entry.setText(' ab');
	assert.equal(timers.pending.size, 1);
	assert.equal([...timers.pending.values()][0][1], 1000);
	// a change cancels the pending warning
	entry.setText('ab ');
	assert.equal(timers.pending.size, 1);
	timers.fire();
	assert.deepEqual([entry.state.icon, entry.state.tooltip, entry.state.classes.has('warning')], ['dialog-warning', 'Filenames should not start or end with a space', true]);
	entry.setText('abc');
	assert.equal(entry.state.classes.has('warning'), false);
	assert.equal(entry.state.keys[0]({ keyval: 'z', control: true }), true);
	assert.equal(entry.state.text, 'orig');
	assert.equal(entry.state.keys[0]({ keyval: 'Z', control: true }), false);
	assert.equal(entry.state.keys[0]({ keyval: 'z', control: false }), false);
	input.dispose();
	const noOriginal = fakeEntry();
	new XfceFilenameInput(noOriginal, {}, fakeTimers());
	assert.equal(noOriginal.state.keys[0]({ keyval: 'z', control: true }), false);
});

test('filename checks use GRegex UCP whitespace, not JavaScript \\s', () => {
	assert.equal(checkFilename('\uFEFFa').whitespaceWarning, false);
	assert.equal(checkFilename('\u3000a').whitespaceWarning, true);
	assert.equal(checkFilename('a\u2029').whitespaceWarning, true);
	assert.equal(checkFilename('\u0085a').whitespaceWarning, false);
	assert.equal(checkFilename(' name ').whitespaceWarning, true);
});

test('GKeyFile malformed input and Name lookup match the host GLib oracle', () => {
	const fixture = JSON.parse(readFileSync('src/xfce/xfdesktop/tests/unit/fixtures/key-file-glib.json', 'utf8'));
	for (const c of fixture.cases) {
		const bytes = Buffer.from(c.bytes, 'base64');
		if (!c.ok) assert.throws(() => parseKeyFile(bytes), c.name);
		else {
			const file = parseKeyFile(bytes);
			assert.equal(keyFileString(file.get('Desktop Entry'), 'Name') ?? null, c.value, c.name);
			for (const raw of c.raw) {
				const value = file.getRawValue(Buffer.from(raw.group, 'base64'), Buffer.from(raw.key, 'base64'));
				assert.equal(value === undefined ? null : Buffer.from(value).toString('base64'), raw.value, c.name + ' raw bytes');
			}
			for (const comment of c.comments) {
				assert.equal(file.getComment(comment.group, comment.key) ?? null, comment.value, c.name + ' comment');
			}
		}
	}
});
