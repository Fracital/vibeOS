// Stages real upstream Visual Studio Code 1.149.0 Web Workbench into
// public/electron-apps/vscode/ as a single gzipped ASAR archive plus icon,
// LICENSE, and SOURCE metadata.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const VSCODE_VERSION = '1.149.0';
const VSCODE_COMMIT = 'fd90a6deb021003d28f232fd2199a70348aa3d28';
const VSCODE_URL = `https://vscode.download.prss.microsoft.com/dbazure/download/stable/${VSCODE_COMMIT}/vscode-web.tar.gz`;
const VSCODE_DESKTOP_URL = 'https://update.code.visualstudio.com/latest/linux-x64/stable';
const STAGE_REVISION = '1';
const DESKTOP_STAGE_REVISION = '1';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const cacheDir = join(root, '.parity', 'vscode-web');
const cachedTarball = join(cacheDir, 'vscode-web.tar.gz');
const cachedExtracted = join(cacheDir, 'vscode-web');
const desktopCacheDir = join(root, '.parity', 'vscode-desktop');
const desktopCachedTarball = join(desktopCacheDir, 'vscode-desktop.tar.gz');
const desktopCachedAppDir = join(desktopCacheDir, 'VSCode-linux-x64', 'resources', 'app');
const tmpExtracted = '/tmp/vscode-web-check/vscode-web';
const tmpRoot = '/tmp/vscode-web-check';

const outDir = join(root, 'public', 'electron-apps', 'vscode');
const outAsarGz = join(outDir, 'bundle.asar.gz');
const outDesktopAsarGz = join(outDir, 'desktop.asar.gz');
const outIcon = join(outDir, 'icon.png');
const outLicense = join(outDir, 'LICENSE');
const outSource = join(outDir, 'SOURCE');
const outStamp = join(outDir, '.stamp');
const outDesktopStamp = join(outDir, '.desktop-stamp');

// Core built-in extensions to include (skipping multi-megabyte language servers).
const INCLUDED_EXTENSIONS = [
	'theme-defaults',
	'theme-modern-icons',
	'theme-seti',
	'javascript',
	'typescript-basics',
	'html',
	'css',
	'json',
	'markdown-basics',
	'python',
	'shellscript',
	'c',
	'rust',
	'go',
	'yaml',
	'xml',
	'diff',
	'docker',
	'ini',
	'sql',
	'java',
	'lua',
	'php',
	'ruby',
	'scss',
	'less',
	'bat',
	'powershell',
	'make',
	'log',
	'emmet',
	'configuration-editing',
	'merge-conflict',
];

const VIBEOS_FS_PACKAGE_JSON = JSON.stringify(
	{
		name: 'vibeos-fs',
		displayName: 'vibeOS Filesystem and Terminal',
		description: 'Bridges VS Code Web to the vibeOS kernel filesystem and XFCE Terminal.',
		version: '1.0.0',
		publisher: 'vibeos',
		engines: { vscode: '^1.80.0' },
		categories: ['Other'],
		capabilities: {
			virtualWorkspaces: true,
			untrustedWorkspaces: { supported: true },
		},
		browser: './dist/browser/extension.js',
		activationEvents: [
			'onFileSystem:vibeos',
			'onCommand:vibeos.openTerminal',
			'onStartupFinished',
		],
		contributes: {
			commands: [
				{
					command: 'vibeos.openTerminal',
					title: 'Open XFCE Terminal',
					category: 'vibeOS',
				},
			],
			keybindings: [
				{
					command: 'vibeos.openTerminal',
					key: 'ctrl+`',
					mac: 'ctrl+`',
				},
				{
					command: 'vibeos.openTerminal',
					key: 'ctrl+shift+`',
					mac: 'ctrl+shift+`',
				},
			],
			menus: {
				commandPalette: [{ command: 'vibeos.openTerminal' }],
			},
		},
	},
	null,
	2
);

const VIBEOS_FS_EXTENSION_JS = `'use strict';
const vscode = require('vscode');

const CHANNEL_NAME = 'vibeos-vscode-host';
const RPC_TIMEOUT_MS = 30000;

function createRpcClient() {
	const channel = new BroadcastChannel(CHANNEL_NAME);
	const pending = new Map();
	let nextId = 1;

	channel.onmessage = (event) => {
		const msg = event.data;
		if (!msg || msg.kind !== 'vibeos-rpc-res' || typeof msg.id !== 'string') return;
		const entry = pending.get(msg.id);
		if (!entry) return;
		pending.delete(msg.id);
		clearTimeout(entry.timer);
		if (msg.ok) {
			entry.resolve(msg.result);
		} else {
			const err = new Error(msg.message || 'vibeOS RPC error');
			err.code = msg.code || 'UNKNOWN';
			entry.reject(err);
		}
	};

	function call(op, args) {
		return new Promise((resolve, reject) => {
			const id = 'vs-' + Date.now().toString(36) + '-' + (nextId++);
			const timer = setTimeout(() => {
				pending.delete(id);
				const err = new Error('vibeOS filesystem RPC timed out for ' + op);
				err.code = 'ETIMEDOUT';
				reject(err);
			}, RPC_TIMEOUT_MS);
			pending.set(id, { resolve, reject, timer });
			channel.postMessage({ kind: 'vibeos-rpc-req', id, op, args });
		});
	}

	return {
		call,
		dispose() {
			for (const entry of pending.values()) {
				clearTimeout(entry.timer);
				entry.reject(new Error('vibeOS RPC channel closed'));
			}
			pending.clear();
			channel.close();
		},
	};
}

function mapFsError(err, uri) {
	const code = (err && err.code) || '';
	const msg = (err && err.message) || String(err);
	if (code === 'ENOENT' || /ENOENT/i.test(msg)) return vscode.FileSystemError.FileNotFound(uri);
	if (code === 'EEXIST' || /EEXIST/i.test(msg)) return vscode.FileSystemError.FileExists(uri);
	if (code === 'EISDIR' || /EISDIR/i.test(msg)) return vscode.FileSystemError.FileIsADirectory(uri);
	if (code === 'ENOTDIR' || /ENOTDIR/i.test(msg)) return vscode.FileSystemError.FileNotADirectory(uri);
	if (code === 'EACCES' || code === 'EPERM' || /EACCES|EPERM/i.test(msg)) {
		return vscode.FileSystemError.NoPermissions(uri);
	}
	return vscode.FileSystemError.Unavailable(msg);
}

class VibeosFileSystemProvider {
	constructor(rpc) {
		this._rpc = rpc;
		this._emitter = new vscode.EventEmitter();
		this.onDidChangeFile = this._emitter.event;
	}

	watch() {
		return new vscode.Disposable(() => {});
	}

	async stat(uri) {
		try {
			return await this._rpc.call('stat', { path: uri.path || '/' });
		} catch (err) {
			throw mapFsError(err, uri);
		}
	}

	async readDirectory(uri) {
		try {
			return await this._rpc.call('readDirectory', { path: uri.path || '/' });
		} catch (err) {
			throw mapFsError(err, uri);
		}
	}

	async createDirectory(uri) {
		try {
			await this._rpc.call('createDirectory', { path: uri.path || '/' });
			this._emitter.fire([{ type: vscode.FileChangeType.Created, uri }]);
		} catch (err) {
			throw mapFsError(err, uri);
		}
	}

	async readFile(uri) {
		try {
			const data = await this._rpc.call('readFile', { path: uri.path || '/' });
			return data instanceof Uint8Array ? data : new Uint8Array(data);
		} catch (err) {
			throw mapFsError(err, uri);
		}
	}

	async writeFile(uri, content, options) {
		try {
			const bytes = content instanceof Uint8Array ? content : new Uint8Array(content);
			await this._rpc.call('writeFile', {
				path: uri.path || '/',
				content: bytes,
				create: Boolean(options && options.create),
				overwrite: Boolean(options && options.overwrite),
			});
			this._emitter.fire([{ type: vscode.FileChangeType.Changed, uri }]);
		} catch (err) {
			throw mapFsError(err, uri);
		}
	}

	async delete(uri, options) {
		try {
			await this._rpc.call('delete', {
				path: uri.path || '/',
				recursive: Boolean(options && options.recursive),
			});
			this._emitter.fire([{ type: vscode.FileChangeType.Deleted, uri }]);
		} catch (err) {
			throw mapFsError(err, uri);
		}
	}

	async rename(oldUri, newUri, options) {
		try {
			await this._rpc.call('rename', {
				oldPath: oldUri.path || '/',
				newPath: newUri.path || '/',
				overwrite: Boolean(options && options.overwrite),
			});
			this._emitter.fire([
				{ type: vscode.FileChangeType.Deleted, uri: oldUri },
				{ type: vscode.FileChangeType.Created, uri: newUri },
			]);
		} catch (err) {
			throw mapFsError(err, newUri);
		}
	}

	dispose() {
		this._emitter.dispose();
	}
}

function activate(context) {
	const rpc = createRpcClient();
	const fsProvider = new VibeosFileSystemProvider(rpc);

	context.subscriptions.push(
		{ dispose: () => rpc.dispose() },
		fsProvider,
		vscode.workspace.registerFileSystemProvider('vibeos', fsProvider, {
			isCaseSensitive: true,
			isReadonly: false,
		}),
		vscode.commands.registerCommand('vibeos.openTerminal', async () => {
			const folder = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0];
			const cwd = folder && folder.uri && folder.uri.path ? folder.uri.path : '/home/user';
			await rpc.call('openTerminal', { cwd });
		})
	);
}

function deactivate() {}

exports.activate = activate;
exports.deactivate = deactivate;
`;

function computeStamp() {
	return createHash('sha256')
		.update(
			JSON.stringify({
				version: VSCODE_VERSION,
				commit: VSCODE_COMMIT,
				stageRevision: STAGE_REVISION,
				extensions: INCLUDED_EXTENSIONS,
				pkg: VIBEOS_FS_PACKAGE_JSON,
				ext: VIBEOS_FS_EXTENSION_JS,
			})
		)
		.digest('hex');
}

function ensureUpstreamSource() {
	mkdirSync(cacheDir, { recursive: true });
	if (existsSync(join(cachedExtracted, 'out', 'vs', 'workbench', 'workbench.web.main.internal.js'))) {
		if (existsSync(tmpRoot)) {
			rmSync(tmpRoot, { recursive: true, force: true });
		}
		return cachedExtracted;
	}

	if (existsSync(join(tmpExtracted, 'out', 'vs', 'workbench', 'workbench.web.main.internal.js'))) {
		console.log('stage-vscode: moving cached upstream tree from /tmp/vscode-web-check to .parity/vscode-web/');
		execFileSync('cp', ['-a', tmpExtracted, cachedExtracted], { stdio: 'inherit' });
		rmSync(tmpRoot, { recursive: true, force: true });
		return cachedExtracted;
	}

	if (!existsSync(cachedTarball)) {
		console.log(`stage-vscode: downloading VS Code Web ${VSCODE_VERSION} from ${VSCODE_URL}`);
		execFileSync('curl', ['-fsSL', '-o', cachedTarball, VSCODE_URL], { stdio: 'inherit' });
	}

	console.log('stage-vscode: extracting vscode-web.tar.gz into .parity/vscode-web/');
	rmSync(cachedExtracted, { recursive: true, force: true });
	execFileSync('tar', ['-xzf', cachedTarball, '-C', cacheDir], { stdio: 'inherit' });

	if (!existsSync(join(cachedExtracted, 'out', 'vs', 'workbench', 'workbench.web.main.internal.js'))) {
		throw new Error(`stage-vscode: expected extracted workbench at ${cachedExtracted}`);
	}
	return cachedExtracted;
}

function collectFilesRecursive(baseDir, relDir, outEntries, filterFn) {
	const absDir = join(baseDir, relDir);
	if (!existsSync(absDir)) return;
	const entries = readdirSync(absDir, { withFileTypes: true }).sort((a, b) =>
		a.name.localeCompare(b.name)
	);
	for (const entry of entries) {
		const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
		const absPath = join(absDir, entry.name);
		if (entry.isDirectory()) {
			collectFilesRecursive(baseDir, relPath, outEntries, filterFn);
		} else if (entry.isFile()) {
			if (filterFn && !filterFn(relPath)) continue;
			outEntries.push({ relPath, data: readFileSync(absPath) });
		}
	}
}

function addSingleFile(baseDir, relPath, outEntries, required = true) {
	const absPath = join(baseDir, relPath);
	if (!existsSync(absPath)) {
		if (required) throw new Error(`stage-vscode: missing required upstream file: ${relPath}`);
		return;
	}
	outEntries.push({ relPath, data: readFileSync(absPath) });
}

// Build a valid Chromium Pickle + JSON ASAR buffer readable by src/electron/asar.ts.
function packAsar(entries) {
	const rootNode = { files: {} };
	const buffers = [];
	let offset = 0;

	for (const { relPath, data } of entries) {
		const parts = relPath.split('/').filter(Boolean);
		let node = rootNode;
		for (let i = 0; i < parts.length - 1; i++) {
			const part = parts[i];
			if (!node.files[part]) {
				node.files[part] = { files: {} };
			}
			node = node.files[part];
		}
		const fileName = parts[parts.length - 1];
		node.files[fileName] = {
			size: data.length,
			offset: String(offset),
		};
		buffers.push(data);
		offset += data.length;
	}

	const headerJson = Buffer.from(JSON.stringify(rootNode), 'utf8');
	const jsonLen = headerJson.length;
	const paddedJsonLen = Math.ceil(jsonLen / 4) * 4;
	const headerPicklePayloadSize = 4 + paddedJsonLen;
	const headerSize = 4 + headerPicklePayloadSize;

	const headerBuf = Buffer.alloc(16 + paddedJsonLen);
	headerBuf.writeUInt32LE(4, 0);
	headerBuf.writeUInt32LE(headerSize, 4);
	headerBuf.writeUInt32LE(headerPicklePayloadSize, 8);
	headerBuf.writeUInt32LE(jsonLen, 12);
	headerJson.copy(headerBuf, 16);

	return Buffer.concat([headerBuf, ...buffers]);
}

function parseAsarBuffer(buf) {
	const headerSize = buf.readUInt32LE(4);
	const jsonLen = buf.readUInt32LE(12);
	const header = JSON.parse(buf.subarray(16, 16 + jsonLen).toString('utf8'));
	const dataBase = 8 + headerSize;
	return {
		extractMatching(predicate, outEntries, destPrefix) {
			const walk = (node, relPrefix) => {
				if (!node || !node.files) return;
				for (const name of Object.keys(node.files).sort()) {
					const child = node.files[name];
					const rel = relPrefix ? `${relPrefix}/${name}` : name;
					if (child.files) {
						walk(child, rel);
					} else if (typeof child.offset === 'string' && typeof child.size === 'number' && !child.unpacked) {
						if (!predicate(rel)) continue;
						const start = dataBase + Number(child.offset);
						const data = Buffer.from(buf.subarray(start, start + child.size));
						outEntries.push({ relPath: destPrefix ? `${destPrefix}/${rel}` : rel, data });
					}
				}
			};
			walk(header, '');
		},
	};
}

function computeDesktopStamp() {
	return createHash('sha256')
		.update(
			JSON.stringify({
				version: VSCODE_VERSION,
				desktopRevision: DESKTOP_STAGE_REVISION,
				extensions: INCLUDED_EXTENSIONS,
			})
		)
		.digest('hex');
}

function ensureDesktopUpstreamSource() {
	mkdirSync(desktopCacheDir, { recursive: true });
	if (existsSync(join(desktopCachedAppDir, 'out', 'main.js')) && existsSync(join(desktopCachedAppDir, 'out', 'mainImpl.js'))) {
		return desktopCachedAppDir;
	}
	if (!existsSync(desktopCachedTarball)) {
		console.log(`stage-vscode: downloading VS Code Desktop ${VSCODE_VERSION} from ${VSCODE_DESKTOP_URL}`);
		execFileSync('curl', ['-fsSL', '-o', desktopCachedTarball, VSCODE_DESKTOP_URL], { stdio: 'inherit' });
	}
	console.log('stage-vscode: extracting vscode-desktop.tar.gz into .parity/vscode-desktop/');
	execFileSync('tar', ['-xzf', desktopCachedTarball, '-C', desktopCacheDir], { stdio: 'inherit' });
	if (!existsSync(join(desktopCachedAppDir, 'out', 'main.js'))) {
		throw new Error(`stage-vscode: expected desktop app at ${desktopCachedAppDir}`);
	}
	return desktopCachedAppDir;
}

function stageDesktop() {
	const expectedStamp = computeDesktopStamp();
	if (
		existsSync(outDesktopStamp) &&
		readFileSync(outDesktopStamp, 'utf8').trim() === expectedStamp &&
		existsSync(outDesktopAsarGz)
	) {
		return;
	}

	const appDir = ensureDesktopUpstreamSource();
	mkdirSync(outDir, { recursive: true });

	const entries = [];
	const skipMaps = (relPath) => !relPath.endsWith('.map');

	// Core desktop VS Code metadata and main/preload/workbench/worker files.
	addSingleFile(appDir, 'package.json', entries, true);
	addSingleFile(appDir, 'product.json', entries, true);
	addSingleFile(appDir, 'out/main.js', entries, true);
	addSingleFile(appDir, 'out/mainImpl.js', entries, true);
	addSingleFile(appDir, 'out/bootstrap-fork.js', entries, true);
	addSingleFile(appDir, 'out/nls.messages.js', entries, true);
	addSingleFile(appDir, 'out/nls.messages.json', entries, true);
	addSingleFile(appDir, 'out/nls.keys.json', entries, true);
	addSingleFile(appDir, 'out/date', entries, false);

	addSingleFile(appDir, 'out/vs/base/parts/sandbox/electron-browser/preload.js', entries, true);
	addSingleFile(appDir, 'out/vs/base/parts/sandbox/electron-browser/preload-aux.js', entries, false);

	collectFilesRecursive(appDir, 'out/vs/code/electron-browser/workbench', entries, skipMaps);

	addSingleFile(appDir, 'out/vs/workbench/workbench.desktop.main.js', entries, true);
	addSingleFile(appDir, 'out/vs/workbench/workbench.desktop.main.css', entries, true);
	addSingleFile(appDir, 'out/vs/editor/common/services/editorWebWorkerMain.js', entries, true);
	addSingleFile(appDir, 'out/vs/workbench/api/worker/extensionHostWorkerMain.js', entries, true);
	addSingleFile(
		appDir,
		'out/vs/workbench/services/extensions/worker/webWorkerExtensionHostIframe.html',
		entries,
		false
	);
	addSingleFile(
		appDir,
		'out/vs/workbench/services/textMate/browser/backgroundTokenization/worker/textMateTokenizationWorker.workerMain.js',
		entries,
		false
	);
	addSingleFile(
		appDir,
		'out/vs/workbench/services/search/worker/localFileSearchMain.js',
		entries,
		false
	);
	addSingleFile(
		appDir,
		'out/vs/workbench/services/languageDetection/browser/languageDetectionWebWorkerMain.js',
		entries,
		false
	);

	collectFilesRecursive(
		appDir,
		'out/vs/workbench/services/keybinding/browser/keyboardLayouts',
		entries,
		skipMaps
	);
	collectFilesRecursive(appDir, 'out/vs/workbench/contrib/webview/browser/pre', entries, skipMaps);
	collectFilesRecursive(appDir, 'out/media', entries, skipMaps);

	// Unpack codicons, vscode-oniguruma, and vscode-textmate from node_modules.asar.
	const nmAsarPath = join(appDir, 'node_modules.asar');
	if (existsSync(nmAsarPath)) {
		const nmAsar = parseAsarBuffer(readFileSync(nmAsarPath));
		nmAsar.extractMatching(
			(rel) =>
				(rel.startsWith('@vscode/codicons/dist/') && (rel.endsWith('.css') || rel.endsWith('.ttf'))) ||
				(rel.startsWith('vscode-oniguruma/') && !rel.endsWith('.map')) ||
				(rel.startsWith('vscode-textmate/') && !rel.endsWith('.map')),
			entries,
			'node_modules'
		);
	}
	// Include unpacked onig.wasm under both node_modules and node_modules.asar.unpacked.
	const onigUnpacked = join(appDir, 'node_modules.asar.unpacked', 'vscode-oniguruma', 'release', 'onig.wasm');
	if (existsSync(onigUnpacked)) {
		const onigBytes = readFileSync(onigUnpacked);
		entries.push({ relPath: 'node_modules/vscode-oniguruma/release/onig.wasm', data: onigBytes });
		entries.push({ relPath: 'node_modules.asar.unpacked/vscode-oniguruma/release/onig.wasm', data: onigBytes });
	}

	// Core built-in theme and syntax extensions (skipping >2MB files and maps).
	const maxExtFileBytes = 2 * 1024 * 1024;
	const stagedExtensions = [];
	for (const extName of INCLUDED_EXTENSIONS) {
		const extAbs = join(appDir, 'extensions', extName);
		if (!existsSync(extAbs) || !statSync(extAbs).isDirectory()) continue;
		stagedExtensions.push(extName);
		collectFilesRecursive(appDir, `extensions/${extName}`, entries, (relPath) => {
			if (relPath.endsWith('.map')) return false;
			try {
				return statSync(join(appDir, relPath)).size <= maxExtFileBytes;
			} catch {
				return false;
			}
		});
	}

	// Deduplicate entries by relPath (last wins).
	const dedupMap = new Map();
	for (const entry of entries) {
		dedupMap.set(entry.relPath, entry);
	}
	const finalEntries = [...dedupMap.values()];

	console.log(
		`stage-vscode: packing ${finalEntries.length} desktop files (${stagedExtensions.length} extensions) into desktop.asar.gz...`
	);
	const asarBuffer = packAsar(finalEntries);
	const gzipBuffer = gzipSync(asarBuffer, { level: 6 });

	const maxBytes = 25 * 1024 * 1024;
	if (gzipBuffer.length >= maxBytes) {
		throw new Error(
			`stage-vscode: desktop.asar.gz is ${(gzipBuffer.length / (1024 * 1024)).toFixed(2)} MiB (Cloudflare Pages limit is 25 MiB)`
		);
	}

	writeFileSync(outDesktopAsarGz, gzipBuffer);
	writeFileSync(outDesktopStamp, expectedStamp + '\n', 'utf8');

	console.log(
		`stage-vscode: wrote ${relative(root, outDesktopAsarGz)} (${(gzipBuffer.length / (1024 * 1024)).toFixed(2)} MiB gzip, ${(asarBuffer.length / (1024 * 1024)).toFixed(2)} MiB raw, ${finalEntries.length} files)`
	);
}

function stageWeb() {
	const expectedStamp = computeStamp();
	if (
		existsSync(outStamp) &&
		readFileSync(outStamp, 'utf8').trim() === expectedStamp &&
		existsSync(outAsarGz) &&
		existsSync(outIcon) &&
		existsSync(outLicense) &&
		existsSync(outSource)
	) {
		// Clean up /tmp/vscode-web-check if it is still lying around.
		if (existsSync(tmpRoot)) {
			rmSync(tmpRoot, { recursive: true, force: true });
		}
		return;
	}

	const srcDir = ensureUpstreamSource();
	mkdirSync(outDir, { recursive: true });

	const entries = [];
	const skipMaps = (relPath) => !relPath.endsWith('.map');

	// Core VS Code Web Workbench bundles and workers.
	addSingleFile(srcDir, 'out/nls.messages.js', entries, true);
	addSingleFile(srcDir, 'out/vs/workbench/workbench.web.main.internal.js', entries, true);
	addSingleFile(srcDir, 'out/vs/workbench/workbench.web.main.internal.css', entries, true);
	addSingleFile(srcDir, 'out/vs/editor/common/services/editorWebWorkerMain.js', entries, true);
	addSingleFile(srcDir, 'out/vs/workbench/api/worker/extensionHostWorkerMain.js', entries, true);
	addSingleFile(
		srcDir,
		'out/vs/workbench/services/extensions/worker/webWorkerExtensionHostIframe.html',
		entries,
		true
	);
	addSingleFile(
		srcDir,
		'out/vs/workbench/services/textMate/browser/backgroundTokenization/worker/textMateTokenizationWorker.workerMain.js',
		entries,
		false
	);
	addSingleFile(
		srcDir,
		'out/vs/workbench/services/search/worker/localFileSearchMain.js',
		entries,
		false
	);
	addSingleFile(
		srcDir,
		'out/vs/workbench/services/languageDetection/browser/languageDetectionWebWorkerMain.js',
		entries,
		false
	);

	collectFilesRecursive(
		srcDir,
		'out/vs/workbench/services/keybinding/browser/keyboardLayouts',
		entries,
		skipMaps
	);
	collectFilesRecursive(
		srcDir,
		'out/vs/workbench/contrib/webview/browser/pre',
		entries,
		skipMaps
	);
	collectFilesRecursive(srcDir, 'out/media', entries, skipMaps);

	// Runtime icon font and TextMate / Oniguruma dependencies.
	collectFilesRecursive(
		srcDir,
		'node_modules/@vscode/codicons/dist',
		entries,
		(relPath) => relPath.endsWith('.css') || relPath.endsWith('.ttf')
	);
	collectFilesRecursive(srcDir, 'node_modules/vscode-oniguruma', entries, skipMaps);
	collectFilesRecursive(srcDir, 'node_modules/vscode-textmate', entries, skipMaps);

	// Built-in theme and syntax extensions.
	const stagedExtensions = [];
	for (const extName of INCLUDED_EXTENSIONS) {
		const extAbs = join(srcDir, 'extensions', extName);
		if (!existsSync(extAbs) || !statSync(extAbs).isDirectory()) continue;
		stagedExtensions.push(extName);
		collectFilesRecursive(srcDir, `extensions/${extName}`, entries, skipMaps);
	}

	// Built-in vibeOS filesystem and terminal bridge extension.
	stagedExtensions.push('vibeos-fs');
	entries.push({
		relPath: 'extensions/vibeos-fs/package.json',
		data: Buffer.from(VIBEOS_FS_PACKAGE_JSON, 'utf8'),
	});
	entries.push({
		relPath: 'extensions/vibeos-fs/package.nls.json',
		data: Buffer.from('{}\n', 'utf8'),
	});
	entries.push({
		relPath: 'extensions/vibeos-fs/dist/browser/extension.js',
		data: Buffer.from(VIBEOS_FS_EXTENSION_JS, 'utf8'),
	});

	// Manifest listing all staged extensions for boot.js.
	entries.push({
		relPath: 'extensions-manifest.json',
		data: Buffer.from(
			JSON.stringify({ version: VSCODE_VERSION, commit: VSCODE_COMMIT, extensions: stagedExtensions }),
			'utf8'
		),
	});

	console.log(
		`stage-vscode: packing ${entries.length} files (${stagedExtensions.length} extensions) into ASAR...`
	);
	const asarBuffer = packAsar(entries);
	const gzipBuffer = gzipSync(asarBuffer, { level: 6 });

	const maxBytes = 25 * 1024 * 1024;
	if (gzipBuffer.length >= maxBytes) {
		throw new Error(
			`stage-vscode: bundle.asar.gz is ${(gzipBuffer.length / (1024 * 1024)).toFixed(2)} MiB (Cloudflare Pages limit is 25 MiB)`
		);
	}

	const sha256 = createHash('sha256').update(gzipBuffer).digest('hex');

	writeFileSync(outAsarGz, gzipBuffer);
	if (!existsSync(outIcon)) {
		copyFileSync(join(srcDir, 'code-192.png'), outIcon);
	}
	copyFileSync(join(srcDir, 'LICENSE'), outLicense);

	const sourceText = [
		'Visual Studio Code Web Workbench (unmodified upstream build)',
		`Version: ${VSCODE_VERSION}`,
		`Commit: ${VSCODE_COMMIT}`,
		`Upstream URL: ${VSCODE_URL}`,
		`bundle.asar.gz SHA-256: ${sha256}`,
		`bundle.asar.gz size: ${gzipBuffer.length} bytes`,
		`Uncompressed ASAR size: ${asarBuffer.length} bytes`,
		`Staged files: ${entries.length}`,
		`Staged extensions (${stagedExtensions.length}): ${stagedExtensions.join(', ')}`,
		'',
	].join('\n');
	writeFileSync(outSource, sourceText, 'utf8');
	writeFileSync(outStamp, expectedStamp + '\n', 'utf8');

	console.log(
		`stage-vscode: wrote ${relative(root, outAsarGz)} (${(gzipBuffer.length / (1024 * 1024)).toFixed(2)} MiB gzip, ${(asarBuffer.length / (1024 * 1024)).toFixed(2)} MiB raw, ${entries.length} files)`
	);
}

function main() {
	stageWeb();
	stageDesktop();
}

main();
