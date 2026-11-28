// Expected values come from libxfce4ui 4.21.9 xfce-dialogs.c and
// libxfce4util 4.21.0 xfce-rc-simple.c, xfce-rc-config.c, xfce-resource.c.
import test from 'node:test';
import assert from 'node:assert/strict';
import { XfceRcSimple, XfceRcConfig, resourceConfigDirs, xfceLocaleMatch } from '../xfce-rc.ts';
import { showHelpWithVersion, showHelp, helpUri, helpQuestionSpec, shellParseArgv, findProgramInPath, GTK_RESPONSE_YES, GTK_RESPONSE_NO, GTK_RESPONSE_DELETE_EVENT, GTK_RESPONSE_CLOSE } from '../xfce-dialogs.ts';

const home = { HOME: '/home/u', PATH: '/usr/bin:/bin' };

function fakeHost(env, files = {}, options = {}) {
	const host = {
		env,
		files: new Map(Object.entries(files)),
		logs: [],
		spawned: [],
		shown: [],
		messages: [],
		questions: [],
		dirs: [],
		async readFile(path) { return host.files.get(path); },
		async writeFileAtomic(path, text) { if (options.writeFails) throw new Error('Permission denied'); host.files.set(path, text); },
		async mkdir(path) { host.dirs.push(path); },
		async isExecutable(path) { return (options.executables ?? ['/usr/bin/xfce-open']).includes(path); },
		async spawn(argv, childEnv) { host.spawned.push({ argv, env: childEnv }); if (options.spawnError) throw new Error(options.spawnError); },
		async showUri(uri) { host.shown.push(uri); if (options.showError) throw new Error(options.showError); },
		async question(spec, toggled) {
			host.questions.push(spec);
			for (const active of options.toggles ?? []) toggled(active);
			return options.response ?? GTK_RESPONSE_YES;
		},
		async message(spec) { host.messages.push(spec); return GTK_RESPONSE_CLOSE; },
		log(level, domain, text) { host.logs.push([level, domain, text]); },
	};
	return host;
}

const uri = (locale, extra = '') => 'https://docs.xfce.org/help.php?version=4.21&locale=' + locale + extra;

test('rc line parser follows simple_parse_line', () => {
	const parse = line => XfceRcSimple.parseLine(line);
	assert.deepEqual(parse('[Group]\n'), { section: 'Group' });
	assert.deepEqual(parse('  [a]b] x\n'), { section: 'a]b' });
	assert.equal(parse('[open\n'), undefined);
	assert.equal(parse('# c\n'), undefined);
	assert.equal(parse('   \n'), undefined);
	assert.deepEqual(parse('auto-online = true  \n'), { key: 'auto-online', value: 'true', locale: undefined });
	// a one-character key is dropped
	assert.equal(parse('a=1\n'), undefined);
	assert.deepEqual(parse('Name[de_DE]=Hallo\n'), { key: 'Name', value: 'Hallo', locale: 'de_DE' });
	assert.equal(parse('Name[]=x\n'), undefined);
	assert.equal(parse('Name]=x\n'), undefined);
	assert.deepEqual(parse('key=\\ lead\\ttab\\nnl\\\\bs\\q end\\ \n'), { key: 'key', value: ' lead\ttab\nnl\\bs\\q end ', locale: undefined });
	assert.equal(XfceRcSimple.writeEscaped('  a b\t\\ \n'), '\\ \\ a b\\t\\\\\\ \\n');
});

test('rc files read and write as XfceRcConfig does', async () => {
	assert.deepEqual(resourceConfigDirs({ HOME: '/h', XDG_CONFIG_DIRS: '/etc/xdg/:rel:/opt/x' }), { save: '/h/.config', list: ['/h/.config', '/etc/xdg', '/opt/x'] });
	assert.deepEqual(resourceConfigDirs({ HOME: '/h' }).list, ['/h/.config', '/etc/xdg', '/etc/xfce4']);
	assert.equal(xfceLocaleMatch('de_DE.UTF-8', 'de'), 1);
	assert.equal(xfceLocaleMatch('de_DE.UTF-8', 'de_DE'), 2);
	assert.equal(xfceLocaleMatch('de', 'de'), 50);
	assert.equal(xfceLocaleMatch('de', 'de_DE'), 0);

	// the user file wins, then the system files in XDG_CONFIG_DIRS order;
	// each file is read in its last [section]
	const host = fakeHost(home, {
		'/home/u/.config/xfce4/help.rc': 'other=1\n[G]\nkey=v\n',
		'/etc/xdg/xfce4/help.rc': 'auto-online=ON\n',
	});
	let rc = await XfceRcConfig.open(host, host.env, 'xfce4/help.rc', true);
	assert.equal(rc.readBoolEntry('auto-online', false), true);
	assert.equal(rc.readEntry('other', true), undefined);
	assert.equal(rc.readEntry('key', true), 'v');

	// a write goes into the user file's last group and keeps the rest
	rc = await XfceRcConfig.open(host, host.env, 'xfce4/help.rc', false);
	rc.writeBoolEntry('auto-online', false);
	await rc.close();
	assert.equal(host.files.get('/home/u/.config/xfce4/help.rc'), 'other=1\n\n[G]\nkey=v\nauto-online=false\n\n');
	assert.deepEqual(host.dirs, ['/home/u/.config/xfce4']);

	// localized lines: dropped in the C locale, kept in order otherwise
	const localized = 'Name=x\nName[fr]=f\nName[de]=d\nName[zz]=z\n';
	const write = async env => {
		const h = fakeHost(env, { '/home/u/.config/t.rc': localized });
		const config = await XfceRcConfig.open(h, h.env, 't.rc', false);
		config.writeEntry('k2', 'v');
		await config.close();
		return h.files.get('/home/u/.config/t.rc');
	};
	assert.equal(await write({ ...home, LANG: 'C' }), 'Name=x\nk2=v\n\n');
	// "de" sorts before "fr" but the search from the end appends it, as in the C
	assert.equal(await write(home), 'Name=x\nName[fr]=f\nName[de]=d\nName[zz]=z\nk2=v\n\n');
	const read = async env => (await XfceRcConfig.open(fakeHost(env, { '/home/u/.config/t.rc': localized }), env, 't.rc', true)).readEntry('Name', true);
	assert.equal(await read({ ...home, LANG: 'de_DE.UTF-8' }), 'd');
	assert.equal(await read({ ...home, LANGUAGE: 'it:fr', LANG: 'de_DE' }), 'f');
	assert.equal(await read({ ...home, LANG: 'C' }), 'x');

	// a failed write is reported as libxfce4util's g_critical
	const failing = fakeHost(home, {}, { writeFails: true });
	rc = await XfceRcConfig.open(failing, failing.env, 'xfce4/help.rc', false);
	rc.writeBoolEntry('auto-online', true);
	await rc.close();
	assert.deepEqual(failing.logs, [['critical', 'libxfce4util', 'Unable to open file /home/u/.config/xfce4/help.rc for writing: Permission denied']]);
});

test('help uri, question texts and the shell parse of the launch command', async () => {
	assert.equal(helpUri({ LANG: 'de_DE.UTF-8' }, { component: 'xfwm4', page: 'start' }), uri('de_DE', '&component=xfwm4&page=start'));
	assert.equal(helpUri({ LC_ALL: 'fr_FR@euro', LANG: 'de' }, { version: '4.20', offset: 'top' }), 'https://docs.xfce.org/help.php?version=4.20&locale=fr_FR@euro&offset=top');
	assert.equal(helpUri({}, {}), uri('C'));
	assert.equal(helpQuestionSpec({ applicationName: 'Task Manager', prgname: 'xfce4-taskmanager' }).primary, 'Do you want to read the Task Manager manual online?');
	assert.equal(helpQuestionSpec({ applicationName: 'xfwm4-settings', prgname: 'xfwm4-settings' }).primary, 'Do you want to read the manual online?');
	const spec = helpQuestionSpec({ applicationName: 'a', prgname: 'a', parent: false });
	assert.deepEqual(spec, {
		title: 'Read the manual', icon: 'dialog-question', primary: 'Do you want to read the manual online?',
		secondary: 'You will be redirected to the documentation website where the help pages are maintained and translated.',
		buttons: [{ type: 'stock', label: '_Cancel', response: -9 }, { type: 'stock', label: '_Read Online', response: -8 }],
		modal: false, defaultResponse: -8, focusResponse: -8, check: { label: '_Always go directly to the online documentation', active: false },
	});
	assert.deepEqual(shellParseArgv('/usr/bin/xfce-open --launch WebBrowser \'https://x/?a=1&b=2\''), ['/usr/bin/xfce-open', '--launch', 'WebBrowser', 'https://x/?a=1&b=2']);
	assert.deepEqual(shellParseArgv('a "b\\"c" d\\ e #x'), ['a', 'b"c', 'd e']);
	assert.throws(() => shellParseArgv('x \'y'), /^Error: Text ended before matching quote was found for '\. \(The text was \u201cx 'y\u201d\)$/);
	assert.equal(await findProgramInPath({ env: { PATH: ':/usr/bin' }, cwd: '/w', isExecutable: async p => p === 'xfce-open' }, 'xfce-open'), '/w/xfce-open');
	assert.equal(await findProgramInPath({ env: {}, isExecutable: async p => p === '/usr/bin/xfce-open' }, 'xfce-open'), '/usr/bin/xfce-open');
});

test('showHelpWithVersion asks, launches xfce-open and writes help.rc', async () => {
	const env = { ...home, LANG: 'en_US.UTF-8', DESKTOP_STARTUP_ID: 'x' };
	let host = fakeHost(env);
	await showHelpWithVersion(host, { component: 'xfwm4', page: 'start', applicationName: 'Window Manager', prgname: 'xfwm4-settings' });
	assert.equal(host.questions.length, 1);
	assert.equal(host.questions[0].primary, 'Do you want to read the Window Manager manual online?');
	assert.deepEqual(host.spawned.map(s => s.argv), [['/usr/bin/xfce-open', '--launch', 'WebBrowser', uri('en_US', '&component=xfwm4&page=start')]]);
	assert.equal(host.spawned[0].env.DESKTOP_STARTUP_ID, undefined);
	assert.equal(host.spawned[0].env.LANG, 'en_US.UTF-8');
	assert.deepEqual(host.logs, [['message', 'libxfce4ui', 'startup notification not supported for wayland sessions']]);
	// no toggle: nothing written on Read Online
	assert.equal(host.files.size, 0);
	// the g_message is printed once per process
	await showHelp(host, { applicationName: 'x', prgname: 'x' });
	assert.equal(host.logs.length, 1);
	assert.equal(host.spawned[1].argv[3], uri('en_US'));

	// toggles write at once; Cancel, or closing the window, writes false
	host = fakeHost(home, {}, { toggles: [true], response: GTK_RESPONSE_YES });
	await showHelpWithVersion(host, { component: 'c', applicationName: 'a' });
	assert.equal(host.files.get('/home/u/.config/xfce4/help.rc'), 'auto-online=true\n\n');
	for (const response of [GTK_RESPONSE_NO, GTK_RESPONSE_DELETE_EVENT]) {
		host = fakeHost(home, {}, { toggles: [true, false, true], response });
		await showHelpWithVersion(host, { component: 'c', applicationName: 'a' });
		assert.equal(host.files.get('/home/u/.config/xfce4/help.rc'), 'auto-online=false\n\n');
		assert.equal(host.spawned.length, 0);
	}

	// auto-online skips the question
	host = fakeHost(home, { '/etc/xdg/xfce4/help.rc': 'auto-online=yes\n' });
	await showHelpWithVersion(host, { component: 'c', version: '4.20', applicationName: 'a' });
	assert.equal(host.questions.length, 0);
	assert.equal(host.spawned[0].argv[3], 'https://docs.xfce.org/help.php?version=4.20&locale=C&component=c');
});

test('launch failures show the libxfce4ui error dialog', async () => {
	const failed = { icon: 'dialog-error', primary: 'Failed to open web browser for online documentation', buttons: [{ type: 'mixed', icon: 'window-close-symbolic', label: 'Close', response: -7 }], modal: true };
	let host = fakeHost(home, {}, { spawnError: 'Failed to execute child process \u201c/usr/bin/xfce-open\u201d (Permission denied)' });
	await showHelpWithVersion(host, { applicationName: 'a' });
	assert.deepEqual(host.messages, [{ ...failed, secondary: 'Failed to execute child process \u201c/usr/bin/xfce-open\u201d (Permission denied)' }]);
	// without xfce-open in PATH: gtk_show_uri_on_window
	host = fakeHost(home, {}, { executables: [], showError: 'Operation not supported' });
	await showHelpWithVersion(host, { applicationName: 'a' });
	assert.deepEqual(host.shown, [uri('C')]);
	assert.equal(host.spawned.length, 0);
	assert.deepEqual(host.messages, [{ ...failed, secondary: 'Operation not supported' }]);
});
