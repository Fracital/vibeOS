import test from 'node:test';
import assert from 'node:assert/strict';
import { helpUri, helpLocale, helpRcPaths, readRcEntry, writeRcEntry, rcBool, readAutoOnline, writeAutoOnline } from './help.ts';

test('help URI carries Xfce version, locale without encoding, component and page', () => {
	assert.equal(helpUri({}), 'https://docs.xfce.org/help.php?version=4.21&locale=C&component=notifyd&page=start');
	assert.equal(helpLocale({ LANG: 'en_US.UTF-8', LC_MESSAGES: 'fr_FR.ISO-8859-1' }), 'fr_FR');
	assert.equal(helpLocale({ LC_ALL: 'pt_BR', LANG: 'en_US' }), 'pt_BR');
	assert.deepEqual(helpRcPaths({ HOME: '/h', XDG_CONFIG_DIRS: '/etc/a:rel:/etc/b/' }),
		{ user: '/h/.config/xfce4/help.rc', system: ['/etc/a/xfce4/help.rc', '/etc/b/xfce4/help.rc'] });
});

test('help.rc root group entries read and write like XfceRc', async () => {
	assert.equal(readRcEntry('# c\nauto-online = on\n[Group]\nauto-online=false\n', 'auto-online'), 'on');
	assert.equal(rcBool('YES', false), true);
	assert.equal(rcBool('1', true), false);
	assert.equal(rcBool(undefined, false), false);
	assert.equal(writeRcEntry('', 'auto-online', 'true'), 'auto-online=true\n');
	assert.equal(writeRcEntry('other=1\n[G]\nx=y\n', 'auto-online', 'false'), 'other=1\nauto-online=false\n[G]\nx=y\n');
	assert.equal(writeRcEntry('auto-online=true\n', 'auto-online', 'false'), 'auto-online=false\n');
	const files = new Map([['/etc/xdg/xfce4/help.rc', 'auto-online=true\n']]), dirs = [];
	const fs = {
		readFile: async p => { if (!files.has(p)) throw Error('ENOENT'); return new TextEncoder().encode(files.get(p)); },
		writeFile: async (p, b) => files.set(p, new TextDecoder().decode(b)),
		mkdir: async (p, recursive) => dirs.push([p, recursive]),
	};
	const env = { HOME: '/h' };
	assert.equal(await readAutoOnline(fs, env), true, 'system file applies without a user entry');
	await writeAutoOnline(fs, env, false);
	assert.deepEqual(dirs, [['/h/.config/xfce4', true]]);
	assert.equal(await readAutoOnline(fs, env), false, 'user entry wins');
});
