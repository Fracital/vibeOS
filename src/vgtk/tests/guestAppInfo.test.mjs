// Unit tests for GuestAppInfoService default application persistence,
// custom command launchers, and immediate in-memory AppInfoModel refresh.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

registerHooks({
	resolve(specifier, context, nextResolve) {
		if (specifier.startsWith('.') && !/\.[cm]?[jt]s$/.test(specifier) && context.parentURL?.endsWith('.ts')) {
			return nextResolve(specifier + '.ts', context);
		}
		return nextResolve(specifier, context);
	},
	load(url, context, nextLoad) {
		if (!url.endsWith('.ts')) return nextLoad(url, context);
		const source = readFileSync(fileURLToPath(url), 'utf8');
		const { outputText } = ts.transpileModule(source, {
			compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
		});
		return { format: 'module', shortCircuit: true, source: outputText };
	},
});

const { GuestAppInfoService } = await import('../platform/guestAppInfo.ts');
const { lookupBuiltinMimeType, getBuiltinMimeParents } = await import('../platform/mimeRegistry.ts');
const { ThunarChooserModel, appInfoCreateFromCommandline } = await import('../../xfce/thunar/thunar-chooser-model.ts');
const { ThunarFileCache } = await import('../../xfce/thunar/thunar-file.ts');
const { ThunarFileMetadata } = await import('../../xfce/thunar/thunar-file-metadata.ts');

function makeMemoryFs(initial = {}) {
	const files = new Map();
	const dirs = new Set(['/']);
	const encoder = new TextEncoder();
	const decoder = new TextDecoder();

	const ensureDirs = (p) => {
		const parts = p.split('/').filter(Boolean);
		let cur = '';
		for (let i = 0; i < parts.length; i++) {
			cur += '/' + parts[i];
			dirs.add(cur);
		}
	};
	const put = (p, content) => {
		const parent = p.slice(0, p.lastIndexOf('/')) || '/';
		ensureDirs(parent);
		files.set(p, typeof content === 'string' ? encoder.encode(content) : new Uint8Array(content));
	};
	for (const [k, v] of Object.entries(initial)) put(k, v);

	return {
		files,
		text(p) {
			const b = files.get(p);
			return b ? decoder.decode(b) : null;
		},
		async readFile(p) {
			const b = files.get(p);
			if (!b) throw Object.assign(Error('ENOENT: ' + p), { code: 'ENOENT' });
			return new Uint8Array(b);
		},
		async readDir(p) {
			const clean = p === '/' ? '' : p.replace(/\/+$/, '');
			if (!dirs.has(clean || '/')) throw Object.assign(Error('ENOENT: ' + p), { code: 'ENOENT' });
			const out = new Set();
			const prefix = clean + '/';
			for (const k of files.keys()) {
				if (k.startsWith(prefix)) {
					const rest = k.slice(prefix.length);
					const slash = rest.indexOf('/');
					out.add(slash < 0 ? rest : rest.slice(0, slash));
				}
			}
			for (const d of dirs) {
				if (d !== (clean || '/') && d.startsWith(prefix)) {
					const rest = d.slice(prefix.length);
					const slash = rest.indexOf('/');
					out.add(slash < 0 ? rest : rest.slice(0, slash));
				}
			}
			return [...out].sort();
		},
		async stat(p) {
			if (files.has(p)) {
				const b = files.get(p);
				return { size: b.length, mtime: 1000, directory: false, kind: 'regular' };
			}
			if (dirs.has(p)) {
				return { size: 0, mtime: 1000, directory: true, kind: 'directory' };
			}
			throw Object.assign(Error('ENOENT: ' + p), { code: 'ENOENT' });
		},
		async writeFile(p, data) { put(p, data); },
		async writeFileAtomic(p, data) { put(p, data); },
		async writeGFileContents(p, data) { put(p, data); },
		async mkdir(p) { ensureDirs(p); },
		async rename(from, to) {
			const b = files.get(from);
			if (!b) throw Object.assign(Error('ENOENT: ' + from), { code: 'ENOENT' });
			files.delete(from);
			put(to, b);
		},
		async unlink(p) {
			if (!files.has(p)) throw Object.assign(Error('ENOENT: ' + p), { code: 'ENOENT' });
			files.delete(p);
		},
		async copy() {},
		async openUrl() { throw Error('unused'); },
		releaseUrl() {},
		watch() { return () => {}; },
		watchFile() { return () => {}; },
	};
}

const mousepadDesktop = `[Desktop Entry]
Type=Application
Name=Mousepad
Comment=Simple Text Editor
Exec=mousepad %U
Icon=org.xfce.mousepad
MimeType=text/plain;
`;

const codeDesktop = `[Desktop Entry]
Type=Application
Name=Code
Comment=Code Editor
Exec=code %F
Icon=code
MimeType=text/plain;text/javascript;
`;

test('setAsDefaultForType persists ~/.config/mimeapps.list and refreshes in-memory model', async () => {
	const fs = makeMemoryFs({
		'/usr/share/applications/org.xfce.mousepad.desktop': mousepadDesktop,
		'/usr/share/applications/code.desktop': codeDesktop,
		'/usr/share/mime/globs2': '50:text/javascript:*.js\n50:text/plain:*.txt\n',
		'/usr/share/mime/subclasses': 'text/javascript text/plain\n',
		'/usr/share/mime/aliases': 'application/javascript text/javascript\n',
	});
	const launched = [];
	const service = new GuestAppInfoService(
		fs,
		{ HOME: '/home/user', XDG_CURRENT_DESKTOP: 'XFCE' },
		{
			async launch(entry, opts) { launched.push([entry.id, opts]); },
			async spawn() { return 1; },
			async openUri() {},
		}
	);

	const all = await service.getAll();
	assert.equal(all.length, 2);
	const mousepad = all.find(a => a.id === 'org.xfce.mousepad.desktop');
	const code = all.find(a => a.id === 'code.desktop');
	assert.ok(mousepad && code);

	await service.setAsDefaultForType(mousepad, 'application/javascript');
	const mimeapps = fs.text('/home/user/.config/mimeapps.list');
	assert.ok(mimeapps.includes('[Default Applications]'));
	assert.ok(mimeapps.includes('text/javascript=org.xfce.mousepad.desktop;'));
	assert.ok(mimeapps.includes('[Added Associations]'));

	// Immediately reflected in memory without creating a new service instance.
	const def = await service.defaultForType('text/javascript');
	assert.equal(def?.id, 'org.xfce.mousepad.desktop');

	// queryDefaultHandler resolves trest..js via globs2 and uses the new default.
	const handler = await service.queryDefaultHandler('file:///home/user/Desktop/trest..js');
	assert.equal(handler?.id, 'org.xfce.mousepad.desktop');

	// setAsLastUsedForType adds code.desktop without replacing default.
	await service.setAsLastUsedForType(code, 'text/javascript');
	assert.equal((await service.defaultForType('text/javascript'))?.id, 'org.xfce.mousepad.desktop');
	const forJs = await service.allForType('text/javascript');
	assert.ok(forJs.some(a => a.id === 'code.desktop'));

	// removeSupportsType dissociates mousepad from text/javascript.
	assert.equal(service.canRemoveSupportsType(mousepad), true);
	await service.removeSupportsType(mousepad, 'text/javascript');
	const afterRemove = fs.text('/home/user/.config/mimeapps.list');
	assert.ok(afterRemove.includes('[Removed Associations]'));
	assert.equal((await service.defaultForType('text/javascript'))?.id, 'code.desktop');

	// launchAppInfo passes decoded local file path and URI.
	const ok = await service.launchAppInfo(mousepad, ['file:///home/user/Desktop/trest..js']);
	assert.equal(ok, true);
	assert.deepEqual(launched, [['org.xfce.mousepad.desktop', { files: ['/home/user/Desktop/trest..js'], uris: ['file:///home/user/Desktop/trest..js'] }]]);
});

test('custom command launcher saves .desktop under ~/.local/share/applications and can be deleted', async () => {
	const fs = makeMemoryFs({
		'/usr/share/applications/org.xfce.mousepad.desktop': mousepadDesktop,
		'/usr/share/mime/globs2': '50:text/javascript:*.js\n',
		'/usr/share/mime/subclasses': 'text/javascript text/plain\n',
	});
	const service = new GuestAppInfoService(
		fs,
		{ HOME: '/home/user', XDG_CURRENT_DESKTOP: 'XFCE' },
		{ async launch() {}, async spawn() { return 1; }, async openUri() {} }
	);

	const custom = appInfoCreateFromCommandline('/usr/bin/nano', 'nano');
	assert.equal(custom.id, '');
	await service.setAsDefaultForType(custom, 'text/javascript');
	assert.match(custom.id, /^userapp-nano-[A-Z0-9]{6}\.desktop$/);

	const savedDesktop = fs.text('/home/user/.local/share/applications/' + custom.id);
	assert.ok(savedDesktop);
	assert.ok(savedDesktop.includes('Exec=/usr/bin/nano %f'));
	assert.ok(savedDesktop.includes('Name=nano'));
	assert.ok(savedDesktop.includes('NoDisplay=true'));

	const def = await service.defaultForType('text/javascript');
	assert.equal(def?.id, custom.id);
	assert.equal(service.canDelete(custom), true);
	assert.equal(await service.delete(custom), true);
	assert.equal(fs.text('/home/user/.local/share/applications/' + custom.id), null);
});

test('massive MIME registry resolves .ini, config, code, and extensionless files and recommends Mousepad, Notepad, IDEs, Neovim, and Nano', async () => {
	const desktopFiles = {
		'/usr/share/applications/org.xfce.mousepad.desktop': mousepadDesktop,
		'/usr/share/applications/wine-notepad.desktop': `[Desktop Entry]
Type=Application
Name=Notepad
Exec=notepad %f
Icon=accessories-text-editor
Categories=Wine;Utility;TextEditor;
MimeType=text/plain;application/x-zerosize;
`,
		'/usr/share/applications/vibeos-vscode.desktop': `[Desktop Entry]
Type=Application
Name=Visual Studio Code
Exec=vibeos-open vscode %F
Icon=vscode
Categories=Development;IDE;TextEditor;
MimeType=text/plain;application/x-zerosize;
`,
		'/usr/share/applications/vibeos-cursor.desktop': `[Desktop Entry]
Type=Application
Name=Cursor
Exec=vibeos-open cursor %F
Icon=cursor
Categories=Development;IDE;TextEditor;
MimeType=text/plain;application/x-zerosize;
`,
		'/usr/share/applications/vibeos-antigravity.desktop': `[Desktop Entry]
Type=Application
Name=Antigravity 2.0
Exec=vibeos-open antigravity %F
Icon=antigravity
Categories=Development;IDE;
MimeType=text/plain;
`,
		'/usr/share/applications/vibeos-opencode.desktop': `[Desktop Entry]
Type=Application
Name=OpenCode
Exec=vibeos-open opencode %F
Icon=opencode
Categories=Development;IDE;
MimeType=text/plain;
`,
		'/usr/share/applications/vibeos-claude.desktop': `[Desktop Entry]
Type=Application
Name=Claude
Exec=vibeos-open claude %F
Icon=claude
Categories=Development;IDE;
MimeType=text/plain;
`,
		'/usr/share/applications/term-nvim.desktop': `[Desktop Entry]
Type=Application
Name=Neovim
Exec=nvim %F
Icon=utilities-terminal
Terminal=true
Categories=Utility;TextEditor;Development;
MimeType=text/plain;
`,
		'/usr/share/applications/term-nano.desktop': `[Desktop Entry]
Type=Application
Name=GNU Nano
Exec=nano %F
Icon=utilities-terminal
Terminal=true
Categories=Utility;TextEditor;
MimeType=text/plain;
`,
		// Simulate real rootfs globs2 with missing .ini/.cfg/.conf/.env/Dockerfile/Makefile
		// and colliding *.ts, *.tsx, *.json entries.
		'/usr/share/mime/globs2': [
			'50:text/plain:*.txt',
			'50:text/vnd.trolltech.linguist:*.ts',
			'50:video/mp2t:*.ts',
			'50:application/x-tiled-tsx:*.tsx',
			'50:application/json:*.json',
			'50:application/schema+json:*.json',
		].join('\n') + '\n',
		'/usr/share/mime/subclasses': '',
		'/usr/share/mime/aliases': '',
	};

	const testFiles = [
		['config.ini', 'application/x-wine-extension-ini'],
		['settings.cfg', 'application/x-wine-extension-ini'],
		['nginx.conf', 'text/plain'],
		['setup.inf', 'application/x-wine-extension-ini'],
		['keys.reg', 'text/x-ms-regedit'],
		['run.bat', 'application/x-bat'],
		['build.cmd', 'application/x-cmd'],
		['.env', 'text/plain'],
		['.env.local', 'text/plain'],
		['Cargo.toml', 'application/toml'],
		['compose.yaml', 'application/yaml'],
		['package.json', 'application/json'],
		['tsconfig.jsonc', 'application/jsonc'],
		['app.ts', 'text/typescript'],
		['App.tsx', 'text/tsx'],
		['types.d.ts', 'text/typescript'],
		['main.rs', 'text/rust'],
		['script.py', 'text/x-python'],
		['deploy.sh', 'application/x-shellscript'],
		['Dockerfile', 'text/x-dockerfile'],
		['Makefile', 'text/x-makefile'],
		['CMakeLists.txt', 'text/x-cmake'],
		['README.md', 'text/markdown'],
		['server.log', 'text/x-log'],
		['notes.txt', 'text/plain'],
		['.gitignore', 'text/plain'],
		['.editorconfig', 'application/x-wine-extension-ini'],
	];

	const initialFs = { ...desktopFiles };
	for (const [name] of testFiles) {
		initialFs['/home/user/' + name] = 'sample content\n';
	}
	const fs = makeMemoryFs(initialFs);
	const env = { HOME: '/home/user', XDG_CURRENT_DESKTOP: 'XFCE' };
	const service = new GuestAppInfoService(fs, env, {
		async launch() {},
		async spawn() { return 1; },
		async openUri() {},
	});
	const icons = {
		async lookup(name) { return { url: 'icon:' + name, path: '/' + name, size: 24, scale: 1, symbolic: false }; },
		setTheme() {},
		subscribe() { return () => {}; },
	};
	const files = new ThunarFileCache(fs);
	const metadata = new ThunarFileMetadata(fs, icons, env);

	const expectedIds = [
		'org.xfce.mousepad.desktop',
		'wine-notepad.desktop',
		'vibeos-vscode.desktop',
		'vibeos-cursor.desktop',
		'vibeos-antigravity.desktop',
		'vibeos-opencode.desktop',
		'vibeos-claude.desktop',
		'term-nvim.desktop',
		'term-nano.desktop',
	];

	for (const [name, expectedMime] of testFiles) {
		assert.equal(lookupBuiltinMimeType(name), expectedMime, 'lookupBuiltinMimeType(' + name + ')');
		const tf = await files.getForUri('/home/user/' + name);
		const resolvedMime = await metadata.contentType(tf);
		assert.equal(resolvedMime, expectedMime, 'ThunarFileMetadata.contentType(' + name + ')');

		const recommended = await service.allForType(resolvedMime);
		const ids = recommended.map(a => a.id);
		for (const id of expectedIds) {
			assert.ok(ids.includes(id), `${name} (${resolvedMime}) missing recommended app ${id}; got [${ids.join(', ')}]`);
		}

		const def = await service.queryDefaultHandler('file:///home/user/' + name);
		assert.equal(def?.id, 'org.xfce.mousepad.desktop', 'default handler for ' + name);
	}

	// Verify ThunarChooserModel lists Default + all Recommended Applications for .ini
	const model = new ThunarChooserModel('application/x-wine-extension-ini', service);
	await model.reload();
	assert.equal(model.rows[0].name, 'Default Application');
	assert.deepEqual(model.rows[0].children.map(c => c.name), ['Mousepad']);
	assert.equal(model.rows[1].name, 'Recommended Applications');
	const recNames = model.rows[1].children.map(c => c.name);
	for (const expectedName of ['Mousepad', 'Notepad', 'Visual Studio Code', 'Cursor', 'Antigravity 2.0', 'OpenCode', 'Claude', 'Neovim', 'GNU Nano']) {
		assert.ok(recNames.includes(expectedName), 'Chooser missing ' + expectedName + '; got ' + JSON.stringify(recNames));
	}

	// Verify +json / +xml suffix inheritance automatically includes text/plain
	assert.ok(getBuiltinMimeParents('application/vnd.api+json').includes('text/plain'));
	assert.ok(getBuiltinMimeParents('application/atom+xml').includes('text/plain'));
});
