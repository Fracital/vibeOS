import { installDom } from './vgtk.test-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

installDom();

const {
	GtkCssProvider,
	GtkStyleContext,
	GTK_STYLE_PROVIDER_PRIORITY_FALLBACK,
	GTK_STYLE_PROVIDER_PRIORITY_THEME,
	GTK_STYLE_PROVIDER_PRIORITY_SETTINGS,
	GTK_STYLE_PROVIDER_PRIORITY_APPLICATION,
	GTK_STYLE_PROVIDER_PRIORITY_USER,
	gtkStyleContextAddProvider,
	gtkStyleContextRemoveProvider,
	gtkStyleContextAddProviderForScreen,
	gtkStyleContextRemoveProviderForScreen,
	setGtkCssProviderFileReader,
} = await import('../theme/index.ts');
const { GtkButton } = await import('../widgets/button.ts');

function managedStyles() {
	return document.head.children.filter(
		el => el.tagName === 'STYLE' && el.hasAttribute('data-vgtk-css-provider'),
	);
}

test('GTK3 style provider priority constants match upstream values', () => {
	assert.equal(GTK_STYLE_PROVIDER_PRIORITY_FALLBACK, 1);
	assert.equal(GTK_STYLE_PROVIDER_PRIORITY_THEME, 200);
	assert.equal(GTK_STYLE_PROVIDER_PRIORITY_SETTINGS, 400);
	assert.equal(GTK_STYLE_PROVIDER_PRIORITY_APPLICATION, 600);
	assert.equal(GTK_STYLE_PROVIDER_PRIORITY_USER, 800);
});

test('loadFromData stores CSS, translates GTK selectors and @define-color, and rejects syntax errors', () => {
	const provider = new GtkCssProvider();
	assert.equal(provider.toString(), '');

	const css = '@define-color accent #5294e2;\nbutton:hover { color: @accent; background: transparent; }';
	assert.equal(provider.loadFromData(css), true);
	assert.equal(provider.toString(), css);

	const compiled = provider.getCompiledCss();
	assert.match(compiled, /--vgtk-color-accent:#5294e2/);
	assert.match(compiled, /\.g-button:hover\{color:#5294e2;background:transparent\}/);

	const errors = [];
	provider.connect('parsing-error', (_p, msg) => errors.push(msg));
	assert.equal(provider.loadFromData('button { color: red;'), false);
	assert.equal(errors.length, 1);
	// Previous valid CSS remains intact on parse failure.
	assert.equal(provider.toString(), css);
});

test('loadFromPath reads via explicit reader, default reader, and handles missing files', async () => {
	const provider = new GtkCssProvider();
	const ok = await provider.loadFromPath('/home/user/.config/gtk-3.0/gtk.css', {
		readFile: async path => {
			assert.equal(path, '/home/user/.config/gtk-3.0/gtk.css');
			return new TextEncoder().encode('label { font-weight: 700; }');
		},
	});
	assert.equal(ok, true);
	assert.equal(provider.toString(), 'label { font-weight: 700; }');
	assert.match(provider.getCompiledCss(), /\.g-label\{font-weight:700\}/);

	setGtkCssProviderFileReader(async path => {
		if (path === '/theme/custom.css') return 'entry { color: #eee; }';
		throw new Error('ENOENT');
	});
	try {
		assert.equal(await provider.loadFromPath('/theme/custom.css'), true);
		assert.equal(provider.toString(), 'entry { color: #eee; }');
		assert.equal(await provider.loadFromPath('/theme/missing.css'), false);
		assert.equal(await provider.loadFromPath('   '), false);
	} finally {
		setGtkCssProviderFileReader(null);
	}
});

test('screen providers inject <style> sheets in ascending priority order, update live, and remove cleanly', () => {
	const userP = new GtkCssProvider();
	const themeP = new GtkCssProvider();
	const appP = new GtkCssProvider();
	const fallbackP = new GtkCssProvider();
	userP.loadFromData('button { color: #fff; }');
	themeP.loadFromData('button { color: #ccc; }');
	appP.loadFromData('button { color: #aaa; }');
	fallbackP.loadFromData('button { color: #888; }');

	// Add out of priority order.
	gtkStyleContextAddProviderForScreen(userP, GTK_STYLE_PROVIDER_PRIORITY_USER);
	gtkStyleContextAddProviderForScreen(fallbackP, GTK_STYLE_PROVIDER_PRIORITY_FALLBACK);
	gtkStyleContextAddProviderForScreen(appP, GTK_STYLE_PROVIDER_PRIORITY_APPLICATION);
	gtkStyleContextAddProviderForScreen(themeP, GTK_STYLE_PROVIDER_PRIORITY_THEME);

	try {
		const sheets = managedStyles();
		assert.deepEqual(
			sheets.map(s => Number(s.getAttribute('data-vgtk-css-priority'))),
			[
				GTK_STYLE_PROVIDER_PRIORITY_FALLBACK,
				GTK_STYLE_PROVIDER_PRIORITY_THEME,
				GTK_STYLE_PROVIDER_PRIORITY_APPLICATION,
				GTK_STYLE_PROVIDER_PRIORITY_USER,
			],
		);

		// Live update via loadFromData updates existing <style> in place.
		userP.loadFromData('button { color: #123456; }');
		assert.equal(managedStyles().length, 4);
		assert.match(managedStyles()[3].textContent, /#123456/);

		// Re-adding an existing provider updates its priority without duplicating.
		gtkStyleContextAddProviderForScreen(fallbackP, GTK_STYLE_PROVIDER_PRIORITY_SETTINGS);
		assert.equal(managedStyles().length, 4);
		assert.deepEqual(
			managedStyles().map(s => Number(s.getAttribute('data-vgtk-css-priority'))),
			[
				GTK_STYLE_PROVIDER_PRIORITY_THEME,
				GTK_STYLE_PROVIDER_PRIORITY_SETTINGS,
				GTK_STYLE_PROVIDER_PRIORITY_APPLICATION,
				GTK_STYLE_PROVIDER_PRIORITY_USER,
			],
		);
	} finally {
		gtkStyleContextRemoveProviderForScreen(userP);
		gtkStyleContextRemoveProviderForScreen(themeP);
		gtkStyleContextRemoveProviderForScreen(appP);
		gtkStyleContextRemoveProviderForScreen(fallbackP);
	}
	assert.equal(managedStyles().length, 0);
});

test('widget GtkStyleContext scopes provider rules, orders after screen at equal priority, and cleans up on removeProvider', () => {
	const button = new GtkButton({ label: 'OK', visible: true });
	const ctx = new GtkStyleContext(button);
	const screenProvider = new GtkCssProvider();
	const widgetProvider = new GtkCssProvider();
	screenProvider.loadFromData('button { padding: 4px; }');
	widgetProvider.loadFromData('button { padding: 8px; }');

	gtkStyleContextAddProviderForScreen(screenProvider, GTK_STYLE_PROVIDER_PRIORITY_APPLICATION);
	gtkStyleContextAddProvider(ctx, widgetProvider, GTK_STYLE_PROVIDER_PRIORITY_APPLICATION);

	try {
		const scopeId = button.element.getAttribute('data-vgtk-css-scope');
		assert.ok(scopeId, 'widget element receives a data-vgtk-css-scope attribute');

		const sheets = managedStyles();
		assert.equal(sheets.length, 2);
		assert.equal(sheets[0].getAttribute('data-vgtk-css-scope'), 'screen');
		assert.equal(sheets[1].getAttribute('data-vgtk-css-scope'), scopeId);
		assert.match(sheets[1].textContent, new RegExp(`\\[data-vgtk-css-scope="${scopeId}"\\]\\.g-button\\{padding:8px\\}`));

		// Live update of widget provider updates scoped <style>.
		widgetProvider.loadFromData('button { padding: 12px; }');
		assert.match(sheets[1].textContent, /padding:12px/);

		// Removing widget provider detaches its <style> element.
		gtkStyleContextRemoveProvider(ctx, widgetProvider);
		assert.equal(managedStyles().length, 1);
		assert.equal(ctx.listProviders().length, 0);
	} finally {
		gtkStyleContextRemoveProviderForScreen(screenProvider);
		ctx.dispose();
		button.destroy();
	}
	assert.equal(managedStyles().length, 0);
});
