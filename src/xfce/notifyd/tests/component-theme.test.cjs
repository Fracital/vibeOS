// The source and compiler are staged privately as described in STATUS.md.
const assert = require('node:assert/strict');
const test = require('node:test');
const { readFile } = require('node:fs/promises');
const { resolve, join } = require('node:path');
const parity = resolve(__dirname, '../../../../.parity');
const { ThemeEngine } = require(join(parity, 'notifyd-registry/vgtk/theme/engine.js'));

test('actual ZOMG-PONIES! notification theme is accepted by the shared compiler', async () => {
	const root = join(parity, 'xfce4-notifyd-9031cd94/themes/gtk-3.20/ZOMG-PONIES!');
	const engine = new ThemeEngine({
		readText: path => {
			assert.equal(path, '/usr/share/themes/ZOMG-PONIES!/xfce-notify-4.0/gtk.css');
			return readFile(join(root, 'gtk.css'), 'utf8');
		},
		resolveUrl: async path => 'asset:' + path,
	});
	const css = await engine.loadComponent('ZOMG-PONIES!', 'xfce-notify-4.0/gtk.css', 'xfce-notifyd-bubble');
	assert.match(css, /#ff69b4/);
	assert.match(css, /\.xfce-notifyd-bubble/);
});
