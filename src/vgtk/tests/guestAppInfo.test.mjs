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
const { appInfoCreateFromCommandline } = await import('../../xfce/thunar/thunar-chooser-model.ts');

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
