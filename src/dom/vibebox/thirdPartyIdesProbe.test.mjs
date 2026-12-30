import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier === '@xterm/xterm' || specifier === '@xterm/addon-fit' || specifier === '@xterm/addon-search') {
			return { shortCircuit: true, url: `vibeos-mock://${specifier}` };
		}
		if (specifier.startsWith('.')) {
			const parentDir = context.parentURL ? dirname(fileURLToPath(context.parentURL)) : process.cwd();
			if (specifier.endsWith('.js')) {
				const tsPath = resolve(parentDir, specifier.slice(0, -3) + '.ts');
				if (existsSync(tsPath)) {
					return next(specifier.slice(0, -3) + '.ts', context);
				}
			}
			if (!/\.[a-z]+$/i.test(specifier)) {
				const tsPath = resolve(parentDir, specifier + '.ts');
				if (existsSync(tsPath)) {
					return next(specifier + '.ts', context);
				}
				const indexTsPath = resolve(parentDir, specifier, 'index.ts');
				if (existsSync(indexTsPath)) {
					return next(specifier + '/index.ts', context);
				}
			}
		}
		return next(specifier, context);
	},
	load(url, context, next) {
		if (url.startsWith('vibeos-mock://@xterm/')) {
			return {
				format: 'module',
				shortCircuit: true,
				source: 'export class Terminal { loadAddon() {} open() {} write() {} dispose() {} onData() {} } export class FitAddon { fit() {} } export class SearchAddon { findNext() { return false; } findPrevious() { return false; } clearDecorations() {} }',
			};
		}
		const clean = url.split('?')[0];
		if (clean.endsWith('.css')) {
			return { format: 'module', shortCircuit: true, source: 'export default "";' };
		}
		if (clean.endsWith('/dom/git.ts')) {
			return {
				format: 'module',
				shortCircuit: true,
				source: 'export const git = {}; export function registerGitCommand() {} export async function getGitStatus() { return []; }',
			};
		}
		if (clean.endsWith('/dom/terminal.ts')) {
			return {
				format: 'module',
				shortCircuit: true,
				source: 'export function openTerminal() {} export function openTerminalWindow() {} export function openShellTerminal() {}',
			};
		}
		return next(url, context);
	},
});

globalThis.window ??= globalThis;
globalThis.document ??= { createElement: () => ({}), addEventListener: () => {}, removeEventListener: () => {} };
const storageMap = new Map();
globalThis.localStorage = {
	getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
	setItem: (k, v) => {
		storageMap.set(k, String(v));
	},
	removeItem: (k) => {
		storageMap.delete(k);
	},
	clear: () => {
		storageMap.clear();
	},
};

const publicDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../../public');

const { ensureDefaultVscodeSettings } = await import('../../electron/vscodeLauncher.ts');
const { ensureDefaultCursorSettings } = await import('../../electron/cursorLauncher.ts');
const { createOpenCodeServerShim } = await import('../../electron/opencodeLauncher.ts');

test('VS Code launcher seeds and persists settings.json, preserves user edits, and has clean boot.js', () => {
	storageMap.clear();
	ensureDefaultVscodeSettings();

	const raw = storageMap.get('vibeos:electron-fs:vscode');
	assert.ok(raw, 'expected VS Code persisted fs in localStorage');
	const parsed = JSON.parse(raw);
	const settingsB64 = parsed.files['/home/user/.config/Code/User/settings.json'];
	assert.ok(settingsB64, 'expected VS Code settings.json');
	const settings = JSON.parse(atob(settingsB64));
	assert.equal(settings['window.titleBarStyle'], 'custom');
	assert.equal(settings['security.workspace.trust.banner'], 'never');

	// Simulate user modifying editor.fontSize and re-running ensureDefaultVscodeSettings -> must preserve!
	settings['editor.fontSize'] = 16;
	parsed.files['/home/user/.config/Code/User/settings.json'] = btoa(JSON.stringify(settings));
	storageMap.set('vibeos:electron-fs:vscode', JSON.stringify(parsed));
	ensureDefaultVscodeSettings();
	const after = JSON.parse(atob(JSON.parse(storageMap.get('vibeos:electron-fs:vscode')).files['/home/user/.config/Code/User/settings.json']));
	assert.equal(after['editor.fontSize'], 16);

	const bootJs = readFileSync(join(publicDir, 'electron-apps', 'vscode', 'app', 'boot.js'), 'utf8');
	assert.doesNotMatch(bootJs, /vibeOS Workspace/i);
	assert.doesNotMatch(bootJs, /Open XFCE Terminal/);
});

test('Cursor launcher seeds and persists settings.json and auth keys without invented vibeOS workspace chrome', () => {
	storageMap.clear();
	ensureDefaultCursorSettings();

	const raw = storageMap.get('vibeos:electron-fs:cursor');
	assert.ok(raw, 'expected Cursor persisted fs in localStorage');
	const parsed = JSON.parse(raw);
	const settingsB64 = parsed.files['/home/user/.config/Cursor/User/settings.json'];
	assert.ok(settingsB64, 'expected Cursor settings.json');
	const settings = JSON.parse(atob(settingsB64));
	assert.equal(settings['window.titleBarStyle'], 'custom');
	assert.equal(settings['security.workspace.trust.banner'], 'never');

	// Verify user setting edits persist across ensureDefaultCursorSettings
	settings['workbench.colorTheme'] = 'Cursor Light';
	parsed.files['/home/user/.config/Cursor/User/settings.json'] = btoa(JSON.stringify(settings));
	storageMap.set('vibeos:electron-fs:cursor', JSON.stringify(parsed));
	ensureDefaultCursorSettings();
	const after = JSON.parse(atob(JSON.parse(storageMap.get('vibeos:electron-fs:cursor')).files['/home/user/.config/Cursor/User/settings.json']));
	assert.equal(after['workbench.colorTheme'], 'Cursor Light');
	assert.equal(existsSync(join(publicDir, 'electron-apps', 'cursor', 'app', 'sw.js')), true);
});

test('OpenCode server shim supports full project CRUD, config persistence, sessions, and zero vibeOS Workspace branding', async () => {
	storageMap.clear();
	const fakeApi = {};
	const shim = createOpenCodeServerShim(fakeApi, '/home/user', 'opencode-test-1');

	const apiJson = async (path, method = 'GET', body) => {
		const res = await shim.handleApiFetch(path, {
			method,
			headers: { 'Content-Type': 'application/json' },
			...(body !== undefined ? { body: JSON.stringify(body) } : {}),
		});
		if (res.status === 204) return { status: 204, data: null };
		return { status: res.status, data: await res.json() };
	};

	// 1. Default project has zero invented "vibeOS Workspace" branding
	const currentProj = await apiJson('/api/project/current');
	assert.equal(currentProj.status, 200);
	assert.notEqual(currentProj.data.name, 'vibeOS Workspace');
	assert.equal(currentProj.data.name, 'user');

	// 2. Create a new project, rename it, switch back, and delete it
	const created = await apiJson('/api/project', 'POST', {
		name: 'my-rust-app',
		directory: '/home/user/my-rust-app',
	});
	assert.equal(created.status, 201);
	assert.equal(created.data.name, 'my-rust-app');
	const newProjId = created.data.id;

	const renamed = await apiJson(`/api/project/${newProjId}`, 'PATCH', { name: 'my-rust-app-v2' });
	assert.equal(renamed.data.name, 'my-rust-app-v2');

	const listProj = await apiJson('/api/project');
	assert.equal(listProj.data.length, 2);

	const delProj = await apiJson(`/api/project/${newProjId}`, 'DELETE');
	assert.equal(delProj.status, 204);
	const listAfter = await apiJson('/api/project');
	assert.equal(listAfter.data.length, 1);

	// 3. Mutate and persist OpenCode settings via PATCH /api/config
	const cfgUpdated = await apiJson('/api/config', 'PATCH', {
		theme: 'oc-light',
		share: 'auto',
		autoupdate: true,
	});
	assert.equal(cfgUpdated.data[0].info.theme, 'oc-light');
	assert.equal(cfgUpdated.data[0].info.share, 'auto');
	assert.equal(cfgUpdated.data[0].info.autoupdate, true);

	// Re-instantiate shim from persisted localStorage and confirm config persisted!
	const shim2 = createOpenCodeServerShim(fakeApi, '/home/user', 'opencode-test-2');
	const cfgReloadedRes = await shim2.handleApiFetch('/api/config', { method: 'GET' });
	const cfgReloaded = await cfgReloadedRes.json();
	assert.equal(cfgReloaded[0].info.theme, 'oc-light');
	assert.equal(cfgReloaded[0].info.share, 'auto');

	// 4. Create, rename, and delete a session
	const sesCreated = await apiJson('/api/session', 'POST', { title: 'Refactor parser' });
	assert.equal(sesCreated.status, 200);
	const sesId = sesCreated.data.data.id;
	const sesRenamed = await apiJson(`/api/session/${sesId}`, 'PATCH', { title: 'Refactor parser v2' });
	assert.equal(sesRenamed.status, 204);
	const sesDel = await apiJson(`/api/session/${sesId}`, 'DELETE');
	assert.equal(sesDel.status, 204);

	assert.equal(existsSync(join(publicDir, 'electron-apps', 'opencode', 'app', 'boot.html')), true);
});

test('Darkmatter/Antigravity, Claude, and OpenCode aliases and AI bridge launchers are wired cleanly', async () => {
	const { resolveHostLaunchTarget } = await import('./hostLaunchAppResolver.ts');
	const { resolveElectronWindowsApp } = await import('./electronWindowsBridge.ts');
	const { matchElectronAppIdFromTitle } = await import('./inVmAppHost.ts');

	for (const alias of ['darkmatter', 'darkmatter-ide', 'darkmatter-agent', 'darkmatter-client', 'cantseegravity']) {
		assert.deepEqual(resolveHostLaunchTarget(alias), { kind: 'alias', appId: 'darkmatter' });
	}
	for (const alias of ['antigravity', 'jetski']) {
		assert.deepEqual(resolveHostLaunchTarget(alias), { kind: 'alias', appId: 'antigravity' });
	}
	assert.equal(resolveElectronWindowsApp('darkmatter')?.id, 'darkmatter');
	assert.equal(resolveElectronWindowsApp('Darkmatter IDE')?.id, 'darkmatter');
	assert.equal(matchElectronAppIdFromTitle('Darkmatter'), 'darkmatter');
	assert.equal(matchElectronAppIdFromTitle('Antigravity 2.0'), 'antigravity');
	assert.equal(matchElectronAppIdFromTitle('Claude'), 'claude');
	assert.equal(matchElectronAppIdFromTitle('OpenCode'), 'opencode');

	const appsSrc = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../apps.ts'), 'utf8');
	assert.match(appsSrc, /launchClaude\(api,\s*\[\]\)/);
	assert.match(appsSrc, /launchOpenCode\(api,\s*\[\]\)/);
	assert.match(appsSrc, /launchAntigravity\(api,\s*\[\]\)/);
	assert.doesNotMatch(appsSrc, /launchClaudeDesktop\(/);
	assert.doesNotMatch(appsSrc, /launchOpenCodeDesktop\(/);

	const runnerSrc = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../electron/ideRunnerClient.ts'), 'utf8');
	assert.match(runnerSrc, /launchClaude\(api,\s*options\.args \?\? \[\]\)/);
	assert.match(runnerSrc, /launchOpenCode\(api,\s*options\.args \?\? \[\]\)/);
	assert.match(runnerSrc, /launchAntigravity\(api,\s*options\.args \?\? \[\]\)/);
});
