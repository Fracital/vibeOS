// Builds the preinstalled AI Electron ASAR applications (Claude, Antigravity 2.0, OpenCode)
// into public/electron-apps/{claude,antigravity,opencode}/.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync, inflateSync } from 'node:zlib';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const outBase = join(root, 'public', 'electron-apps');

// Packs an in-memory map of relative paths -> string/Buffer into a valid Electron ASAR archive
// (Chromium Pickle header + 4-byte aligned JSON index + concatenated file payloads).
function packAsar(fileMap) {
	const header = { files: {} };
	const chunks = [];
	let offset = 0;

	const sortedPaths = Object.keys(fileMap).sort();
	for (const relPath of sortedPaths) {
		const raw = fileMap[relPath];
		const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw), 'utf8');
		const parts = relPath.replace(/^\/+/, '').split('/').filter(Boolean);
		let node = header;
		for (let i = 0; i < parts.length - 1; i++) {
			const dir = parts[i];
			if (!node.files[dir]) node.files[dir] = { files: {} };
			node = node.files[dir];
		}
		const leaf = parts[parts.length - 1];
		node.files[leaf] = {
			size: buf.length,
			offset: String(offset),
		};
		chunks.push(buf);
		offset += buf.length;
	}

	const jsonBuf = Buffer.from(JSON.stringify(header), 'utf8');
	const jsonLen = jsonBuf.length;
	const paddedJsonLen = (jsonLen + 3) & ~3;
	const headerSize = 8 + paddedJsonLen;

	const preamble = Buffer.alloc(16 + paddedJsonLen, 0);
	preamble.writeUInt32LE(4, 0);
	preamble.writeUInt32LE(headerSize, 4);
	preamble.writeUInt32LE(4 + paddedJsonLen, 8);
	preamble.writeUInt32LE(jsonLen, 12);
	jsonBuf.copy(preamble, 16);

	return Buffer.concat([preamble, ...chunks]);
}

// Verifies the ASAR binary header and round-trips every file against the original map.
function verifyAsar(bytes, expectedMap) {
	const headerSize = bytes.readUInt32LE(4);
	const jsonLen = bytes.readUInt32LE(12);
	const dataBase = 8 + headerSize;
	const header = JSON.parse(bytes.subarray(16, 16 + jsonLen).toString('utf8'));
	for (const [relPath, expected] of Object.entries(expectedMap)) {
		const parts = relPath.split('/').filter(Boolean);
		let node = header;
		for (const p of parts) {
			if (!node.files || !node.files[p]) throw new Error(`Missing ASAR entry: ${relPath}`);
			node = node.files[p];
		}
		const start = dataBase + Number(node.offset);
		const actual = bytes.subarray(start, start + node.size);
		const expectedBuf = Buffer.isBuffer(expected) ? expected : Buffer.from(String(expected), 'utf8');
		if (!actual.equals(expectedBuf)) {
			throw new Error(`ASAR payload mismatch for ${relPath}`);
		}
	}
}

// Pure-Node RGBA PNG encoder for generating a crisp 128x128 OpenCode icon.
function encodePngRgba(width, height, rgba) {
	const crcTable = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) {
			c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
		}
		crcTable[n] = c >>> 0;
	}
	const crc32 = (buf) => {
		let c = 0xffffffff;
		for (let i = 0; i < buf.length; i++) {
			c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
		}
		return (c ^ 0xffffffff) >>> 0;
	};
	const chunk = (type, data) => {
		const typeBuf = Buffer.from(type, 'ascii');
		const lenBuf = Buffer.alloc(4);
		lenBuf.writeUInt32BE(data.length, 0);
		const crcBuf = Buffer.alloc(4);
		crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
		return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
	};

	const raw = Buffer.alloc(height * (1 + width * 4));
	for (let y = 0; y < height; y++) {
		const rowOff = y * (1 + width * 4);
		raw[rowOff] = 0;
		rgba.copy(raw, rowOff + 1, y * width * 4, (y + 1) * width * 4);
	}
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8; // bit depth
	ihdr[9] = 6; // RGBA
	ihdr[10] = 0;
	ihdr[11] = 0;
	ihdr[12] = 0;

	return Buffer.concat([
		Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
		chunk('IHDR', ihdr),
		chunk('IDAT', deflateSync(raw, { level: 9 })),
		chunk('IEND', Buffer.alloc(0)),
	]);
}

function generateOpenCodeIcon() {
	const size = 128;
	const rgba = Buffer.alloc(size * size * 4, 0);
	const setPx = (x, y, r, g, b, a) => {
		if (x < 0 || y < 0 || x >= size || y >= size) return;
		const i = (y * size + x) * 4;
		rgba[i] = r;
		rgba[i + 1] = g;
		rgba[i + 2] = b;
		rgba[i + 3] = a;
	};
	const fillRect = (x0, y0, w, h, r, g, b, a = 255) => {
		for (let y = y0; y < y0 + h; y++) {
			for (let x = x0; x < x0 + w; x++) setPx(x, y, r, g, b, a);
		}
	};

	// Rounded dark slate tile with subtle border
	const pad = 6;
	const rad = 24;
	for (let y = pad; y < size - pad; y++) {
		for (let x = pad; x < size - pad; x++) {
			const cx = x < pad + rad ? pad + rad : x >= size - pad - rad ? size - pad - rad - 1 : x;
			const cy = y < pad + rad ? pad + rad : y >= size - pad - rad ? size - pad - rad - 1 : y;
			const dx = x - cx;
			const dy = y - cy;
			const dist = Math.hypot(dx, dy);
			if (dist <= rad) {
				const isBorder = dist >= rad - 2.2 || x <= pad + 2 || x >= size - pad - 3 || y <= pad + 2 || y >= size - pad - 3;
				if (isBorder) {
					setPx(x, y, 48, 56, 70, 255);
				} else {
					const grad = Math.floor(((y - pad) / (size - 2 * pad)) * 10);
					setPx(x, y, 14 + grad, 17 + grad, 22 + grad, 255);
				}
			}
		}
	}

	// Geometric OpenCode mark: crisp outer frame + inner block + emerald cursor bar
	// Left blocky "O" / bracket
	fillRect(26, 32, 42, 10, 244, 244, 245);
	fillRect(26, 86, 42, 10, 244, 244, 245);
	fillRect(26, 32, 10, 64, 244, 244, 245);
	fillRect(58, 32, 10, 64, 244, 244, 245);
	// Inner subtle core
	fillRect(42, 50, 10, 28, 113, 128, 150);
	// Right emerald prompt accent ">_"
	fillRect(78, 42, 10, 10, 34, 197, 94);
	fillRect(88, 52, 10, 10, 34, 197, 94);
	fillRect(78, 62, 10, 10, 34, 197, 94);
	fillRect(78, 84, 24, 10, 34, 197, 94);

	return encodePngRgba(size, size, rgba);
}

// ============================================================================
// Shared Electron Main + Preload Factory
// ============================================================================
function createMainJs({ title, width, height, backgroundColor, appId }) {
	return `'use strict';
const path = require('path');
const { app, BrowserWindow, ipcMain, shell, clipboard } = require('electron');

let mainWindow = null;

function createWindow() {
	mainWindow = new BrowserWindow({
		title: ${JSON.stringify(title)},
		width: ${width},
		height: ${height},
		backgroundColor: ${JSON.stringify(backgroundColor)},
		webPreferences: {
			preload: path.join(__dirname, 'preload.js'),
			contextIsolation: true,
			nodeIntegration: false,
		},
	});
	mainWindow.loadFile(path.join(__dirname, 'index.html'));
	mainWindow.on('closed', () => {
		mainWindow = null;
	});
}

ipcMain.handle('app:get-info', () => ({
	appId: ${JSON.stringify(appId)},
	name: app.getName(),
	version: app.getVersion(),
	platform: process.platform,
}));

ipcMain.handle('app:open-external', async (_event, url) => {
	if (typeof url === 'string' && /^https?:\\/\\//i.test(url)) {
		await shell.openExternal(url);
		return true;
	}
	return false;
});

ipcMain.handle('app:copy-text', (_event, text) => {
	clipboard.writeText(String(text || ''));
	return true;
});

ipcMain.handle('app:open-web-window', async (_event, payload) => {
	const url = payload && typeof payload.url === 'string' ? payload.url : '';
	const winTitle = (payload && typeof payload.title === 'string' && payload.title) || ${JSON.stringify(title)};
	if (!/^https?:\\/\\//i.test(url)) return false;
	const child = new BrowserWindow({
		title: winTitle,
		width: 1120,
		height: 740,
		backgroundColor: ${JSON.stringify(backgroundColor)},
	});
	await child.loadURL(url);
	return true;
});

ipcMain.handle('app:http-fetch', async (_event, payload) => {
	const url = payload && typeof payload.url === 'string' ? payload.url : '';
	const init = (payload && payload.init && typeof payload.init === 'object') ? payload.init : undefined;
	if (!/^https?:\\/\\//i.test(url)) {
		throw new Error('httpFetch requires an http(s) URL');
	}
	const bridge = globalThis.__vibeosAiBridge;
	if (bridge && typeof bridge.httpFetch === 'function') {
		return await bridge.httpFetch(url, init);
	}
	const res = await fetch(url, init);
	return {
		ok: res.ok,
		status: res.status,
		statusText: res.statusText,
		text: await res.text(),
	};
});

ipcMain.handle('app:exec', async (_event, payload) => {
	const cmd = payload && typeof payload.cmd === 'string' ? payload.cmd : '';
	const cwd = payload && typeof payload.cwd === 'string' ? payload.cwd : '/home/user';
	const bridge = globalThis.__vibeosAiBridge;
	if (!bridge || typeof bridge.execCommand !== 'function') {
		throw new Error('vibeOS shell exec bridge unavailable');
	}
	return await bridge.execCommand(cmd, cwd);
});

app.whenReady().then(() => {
	createWindow();
	app.on('activate', () => {
		if (BrowserWindow.getAllWindows().length === 0) createWindow();
	});
});

app.on('window-all-closed', () => {
	if (process.platform !== 'darwin') app.quit();
});
`;
}

function createPreloadJs(globalName) {
	return `'use strict';
const { contextBridge, ipcRenderer } = require('electron');

function getHostBridge() {
	try {
		return (window.parent && window.parent.__vibeosAiBridge) || null;
	} catch {
		return null;
	}
}

contextBridge.exposeInMainWorld(${JSON.stringify(globalName)}, {
	getInfo: () => ipcRenderer.invoke('app:get-info'),
	openExternal: (url) => ipcRenderer.invoke('app:open-external', url),
	copyText: (text) => ipcRenderer.invoke('app:copy-text', text),
	openWebWindow: (title, url) => ipcRenderer.invoke('app:open-web-window', { title, url }),
	httpFetch: (url, init) => ipcRenderer.invoke('app:http-fetch', { url, init }),
	execCommand: (cmd, cwd) => ipcRenderer.invoke('app:exec', { cmd, cwd }),
	fs: {
		homeDir: () => {
			const b = getHostBridge();
			return b ? b.homeDir : '/home/user';
		},
		readdir: async (dirPath) => {
			const b = getHostBridge();
			if (!b) throw new Error('vibeOS filesystem bridge unavailable');
			return await b.readdir(dirPath);
		},
		readFile: async (filePath) => {
			const b = getHostBridge();
			if (!b) throw new Error('vibeOS filesystem bridge unavailable');
			return await b.readFile(filePath);
		},
		writeFile: async (filePath, content) => {
			const b = getHostBridge();
			if (!b) throw new Error('vibeOS filesystem bridge unavailable');
			return await b.writeFile(filePath, content);
		},
		mkdir: async (dirPath) => {
			const b = getHostBridge();
			if (!b) throw new Error('vibeOS filesystem bridge unavailable');
			return await b.mkdir(dirPath);
		},
		rm: async (targetPath, recursive) => {
			const b = getHostBridge();
			if (!b) throw new Error('vibeOS filesystem bridge unavailable');
			return await b.rm(targetPath, recursive);
		},
		stat: async (targetPath) => {
			const b = getHostBridge();
			if (!b) throw new Error('vibeOS filesystem bridge unavailable');
			return await b.stat(targetPath);
		},
	},
	openTerminal: (cwd) => {
		const b = getHostBridge();
		if (b) b.openTerminal(cwd);
	},
	openBrowser: (url) => {
		const b = getHostBridge();
		if (b) b.openBrowser(url);
	},
	openApp: async (appId, args) => {
		const b = getHostBridge();
		return b ? await b.openApp(appId, args || []) : false;
	},
});
`;
}

// ============================================================================
// App 1: Claude Desktop
// ============================================================================
function buildClaudeFiles() {
	const pkg = JSON.stringify({
		name: 'claude-desktop',
		productName: 'Claude',
		version: '1.0.0',
		main: 'main.js',
	}, null, 2);

	const indexHtml = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Claude</title>
<link rel="stylesheet" href="styles.css">
</head>
<body>
<div class="app">
	<aside class="sidebar">
		<div class="brand">
			<span class="sparkle" aria-hidden="true">*</span>
			<span class="brand-name">Claude</span>
		</div>
		<button id="new-chat-btn" class="primary-btn" type="button">+ New chat</button>
		<div class="section-label">Recent chats</div>
		<div id="chat-list" class="chat-list"></div>
		<div class="sidebar-footer">
			<button id="open-web-btn" class="ghost-btn" type="button">Open claude.ai Web</button>
			<button id="open-term-btn" class="ghost-btn" type="button">Claude Code Terminal</button>
			<button id="settings-btn" class="ghost-btn" type="button">API Settings</button>
		</div>
	</aside>
	<main class="main">
		<header class="topbar">
			<div class="topbar-left">
				<select id="model-select" class="model-select" aria-label="Model">
					<option value="claude-sonnet-4-5">Claude Sonnet 4.5</option>
					<option value="claude-opus-4-5">Claude Opus 4.5</option>
					<option value="claude-haiku-4-5">Claude Haiku 4.5</option>
				</select>
				<span id="mode-pill" class="pill">Workspace Mode</span>
			</div>
			<div class="topbar-right">
				<button id="attach-file-btn" class="chip-btn" type="button">+ Attach File</button>
				<button id="web-launch-btn" class="chip-btn accent" type="button">Launch claude.ai</button>
			</div>
		</header>
		<div id="messages" class="messages"></div>
		<div id="attachments" class="attachments"></div>
		<form id="composer" class="composer">
			<textarea id="prompt" rows="2" placeholder="Message Claude... (Enter to send, Shift+Enter for newline, /help for workspace commands)"></textarea>
			<div class="composer-actions">
				<span id="status-text" class="status-text">Ready</span>
				<button id="send-btn" class="send-btn" type="submit">Send</button>
			</div>
		</form>
	</main>
</div>

<div id="settings-modal" class="modal hidden" role="dialog" aria-modal="true">
	<div class="modal-card">
		<h3>Anthropic API Settings</h3>
		<p class="muted">Enter your Anthropic API key to chat directly via the Messages API, or click "Launch claude.ai" to use your Claude.ai web account.</p>
		<label class="field">
			<span>Anthropic API Key</span>
			<input id="api-key-input" type="password" placeholder="sk-ant-...">
		</label>
		<label class="field">
			<span>API Base URL</span>
			<input id="api-base-input" type="text" value="https://api.anthropic.com">
		</label>
		<div class="modal-actions">
			<button id="settings-cancel" class="ghost-btn" type="button">Cancel</button>
			<button id="settings-save" class="primary-btn" type="button">Save</button>
		</div>
	</div>
</div>

<div id="file-modal" class="modal hidden" role="dialog" aria-modal="true">
	<div class="modal-card">
		<h3>Attach Workspace File</h3>
		<div class="path-bar">
			<button id="file-up-btn" class="chip-btn" type="button">Up</button>
			<span id="file-cwd" class="mono">/home/user</span>
		</div>
		<div id="file-browser-list" class="file-browser-list"></div>
		<div class="modal-actions">
			<button id="file-cancel" class="ghost-btn" type="button">Close</button>
		</div>
	</div>
</div>

<script src="renderer.js"></script>
</body>
</html>`;

	const stylesCss = `* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; height: 100%; background: #1c1b18; color: #f5f2eb; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; font-size: 14px; }
.app { display: flex; height: 100%; width: 100%; overflow: hidden; }
.sidebar { width: 244px; background: #161512; border-right: 1px solid #2e2c26; display: flex; flex-direction: column; padding: 14px 12px; gap: 10px; flex-shrink: 0; }
.brand { display: flex; align-items: center; gap: 8px; padding: 4px 6px; font-weight: 600; font-size: 16px; letter-spacing: -0.01em; }
.sparkle { display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; border-radius: 7px; background: #d97757; color: #1c1b18; font-weight: 800; font-size: 17px; }
.primary-btn { background: #d97757; color: #191714; border: 0; border-radius: 8px; padding: 8px 12px; font-weight: 600; cursor: pointer; }
.primary-btn:hover { background: #e38667; }
.ghost-btn { background: #24221d; color: #e5e0d5; border: 1px solid #35322b; border-radius: 8px; padding: 7px 10px; text-align: left; cursor: pointer; font-size: 13px; }
.ghost-btn:hover { background: #2f2c25; }
.section-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; color: #9c9588; padding: 4px 6px 0; }
.chat-list { flex: 1; overflow-y: auto; display: flex; flex-direction: column; gap: 4px; }
.chat-item { padding: 8px 10px; border-radius: 7px; cursor: pointer; color: #cfc9bc; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; border: 1px solid transparent; }
.chat-item:hover { background: #23211c; }
.chat-item.active { background: #2b2822; border-color: #423e35; color: #fff; }
.sidebar-footer { display: flex; flex-direction: column; gap: 6px; border-top: 1px solid #2a2822; padding-top: 10px; }
.main { flex: 1; display: flex; flex-direction: column; min-width: 0; background: #1c1b18; }
.topbar { height: 50px; border-bottom: 1px solid #2e2c26; display: flex; align-items: center; justify-content: space-between; padding: 0 16px; gap: 10px; flex-shrink: 0; }
.topbar-left, .topbar-right { display: flex; align-items: center; gap: 8px; }
.model-select { background: #26241f; color: #f5f2eb; border: 1px solid #3a372f; border-radius: 8px; padding: 5px 10px; font-size: 13px; }
.pill { font-size: 11px; padding: 3px 8px; border-radius: 999px; background: #2a2721; color: #c7bfb0; border: 1px solid #3b372f; }
.pill.live { background: rgba(217, 119, 87, 0.16); color: #f1a184; border-color: rgba(217, 119, 87, 0.45); }
.chip-btn { background: #26241f; color: #e5e0d5; border: 1px solid #3a372f; border-radius: 7px; padding: 5px 10px; font-size: 12px; cursor: pointer; }
.chip-btn:hover { background: #322f28; }
.chip-btn.accent { border-color: #d97757; color: #f4b29a; }
.messages { flex: 1; overflow-y: auto; padding: 20px 24px; display: flex; flex-direction: column; gap: 14px; }
.msg { max-width: 820px; width: 100%; margin: 0 auto; padding: 12px 16px; border-radius: 12px; line-height: 1.55; white-space: pre-wrap; word-break: break-word; }
.msg.user { background: #2c2923; border: 1px solid #3e3a31; align-self: flex-end; }
.msg.assistant { background: #22201b; border: 1px solid #302d26; }
.msg-role { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: #a79f91; margin-bottom: 6px; }
.msg.assistant .msg-role { color: #d97757; }
.msg pre { background: #141310; border: 1px solid #2f2c25; border-radius: 8px; padding: 10px 12px; overflow-x: auto; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12.5px; margin: 8px 0; }
.msg code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; background: #2f2c25; padding: 1px 5px; border-radius: 4px; font-size: 12.5px; }
.msg pre code { background: transparent; padding: 0; }
.attachments { display: flex; flex-wrap: wrap; gap: 6px; padding: 0 24px 6px; max-width: 868px; width: 100%; margin: 0 auto; }
.att-chip { display: inline-flex; align-items: center; gap: 6px; background: #2b2822; border: 1px solid #454036; border-radius: 6px; padding: 3px 8px; font-size: 12px; font-family: ui-monospace, monospace; }
.att-chip button { background: transparent; border: 0; color: #c7bfb0; cursor: pointer; padding: 0 2px; }
.composer { max-width: 868px; width: 100%; margin: 0 auto 14px; padding: 0 24px; display: flex; flex-direction: column; gap: 8px; }
.composer textarea { width: 100%; background: #25231e; color: #f5f2eb; border: 1px solid #3e3a31; border-radius: 12px; padding: 11px 14px; font: inherit; resize: none; outline: none; }
.composer textarea:focus { border-color: #d97757; }
.composer-actions { display: flex; justify-content: space-between; align-items: center; }
.status-text { font-size: 12px; color: #9c9588; }
.send-btn { background: #d97757; color: #181613; border: 0; border-radius: 8px; padding: 7px 16px; font-weight: 600; cursor: pointer; }
.send-btn:disabled { opacity: 0.5; cursor: default; }
.modal { position: fixed; inset: 0; background: rgba(0,0,0,0.65); display: flex; align-items: center; justify-content: center; z-index: 50; }
.modal.hidden { display: none; }
.modal-card { width: 440px; max-width: 92vw; background: #23211c; border: 1px solid #3f3b32; border-radius: 12px; padding: 18px; display: flex; flex-direction: column; gap: 12px; }
.modal-card h3 { margin: 0; font-size: 16px; }
.muted { margin: 0; font-size: 12.5px; color: #b5ae9f; line-height: 1.45; }
.field { display: flex; flex-direction: column; gap: 5px; font-size: 12.5px; color: #d5cfc2; }
.field input { background: #181713; border: 1px solid #3a372f; border-radius: 7px; padding: 8px 10px; color: #f5f2eb; font: inherit; }
.modal-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 4px; }
.path-bar { display: flex; align-items: center; gap: 8px; }
.mono { font-family: ui-monospace, monospace; font-size: 12px; color: #cfc9bc; }
.file-browser-list { max-height: 260px; overflow-y: auto; border: 1px solid #35322b; border-radius: 8px; background: #181713; }
.fb-row { padding: 7px 10px; cursor: pointer; display: flex; align-items: center; gap: 8px; border-bottom: 1px solid #24221d; font-size: 13px; }
.fb-row:hover { background: #282520; }
`;

	const rendererJs = `'use strict';
(function () {
	const api = window.claudeDesktop;
	const STORE_CHATS = 'vibeos.claude.chats.v1';
	const STORE_KEY = 'vibeos.claude.apikey.v1';
	const STORE_BASE = 'vibeos.claude.apibase.v1';

	let chats = [];
	let activeChatId = null;
	let attachments = [];
	let busy = false;
	let browseCwd = (api && api.fs && api.fs.homeDir()) || '/home/user';

	const chatListEl = document.getElementById('chat-list');
	const messagesEl = document.getElementById('messages');
	const attachmentsEl = document.getElementById('attachments');
	const promptEl = document.getElementById('prompt');
	const sendBtn = document.getElementById('send-btn');
	const statusEl = document.getElementById('status-text');
	const modelEl = document.getElementById('model-select');
	const modePill = document.getElementById('mode-pill');

	function getApiKey() { return (localStorage.getItem(STORE_KEY) || '').trim(); }
	function getApiBase() { return (localStorage.getItem(STORE_BASE) || 'https://api.anthropic.com').trim().replace(/\\/+$/, ''); }

	function updateModePill() {
		if (getApiKey()) {
			modePill.textContent = 'Anthropic API Live';
			modePill.classList.add('live');
		} else {
			modePill.textContent = 'Workspace Mode';
			modePill.classList.remove('live');
		}
	}

	function loadChats() {
		try {
			const raw = localStorage.getItem(STORE_CHATS);
			chats = raw ? JSON.parse(raw) : [];
		} catch {
			chats = [];
		}
		if (!Array.isArray(chats) || chats.length === 0) {
			createChat();
		} else {
			activeChatId = chats[0].id;
		}
	}

	function saveChats() {
		try { localStorage.setItem(STORE_CHATS, JSON.stringify(chats.slice(0, 30))); } catch {}
	}

	function createChat() {
		const chat = {
			id: 'c-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
			title: 'New chat',
			messages: [
				{
					role: 'assistant',
					content: 'Welcome to Claude Desktop on vibeOS.\\n\\n- Click "Launch claude.ai" to open the live claude.ai web app in an Electron window.\\n- Or open "API Settings" and add your Anthropic API key to chat directly with Claude models.\\n- You can also run local workspace commands right here: /ls [dir], /read <path>, /terminal, /web, or /help.',
				},
			],
		};
		chats.unshift(chat);
		activeChatId = chat.id;
		saveChats();
		render();
	}

	function activeChat() {
		return chats.find((c) => c.id === activeChatId) || chats[0];
	}

	function escapeHtml(str) {
		return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
	}

	function renderMarkdown(text) {
		const parts = String(text).split(/(\`\`\`[\\s\\S]*?\`\`\`)/g);
		return parts.map((part) => {
			if (part.startsWith('\`\`\`') && part.endsWith('\`\`\`')) {
				const body = part.slice(3, -3).replace(/^[a-z0-9_-]*\\n/i, '');
				return '<pre><code>' + escapeHtml(body) + '</code></pre>';
			}
			let html = escapeHtml(part);
			html = html.replace(/\`([^\`]+)\`/g, '<code>$1</code>');
			html = html.replace(/\\*\\*([^*]+)\\*\\*/g, '<strong>$1</strong>');
			return html;
		}).join('');
	}

	function render() {
		chatListEl.innerHTML = '';
		for (const c of chats) {
			const div = document.createElement('div');
			div.className = 'chat-item' + (c.id === activeChatId ? ' active' : '');
			div.textContent = c.title || 'New chat';
			div.onclick = () => { activeChatId = c.id; render(); };
			chatListEl.appendChild(div);
		}

		const chat = activeChat();
		messagesEl.innerHTML = '';
		if (chat) {
			for (const m of chat.messages) {
				const box = document.createElement('div');
				box.className = 'msg ' + m.role;
				const role = document.createElement('div');
				role.className = 'msg-role';
				role.textContent = m.role === 'user' ? 'You' : 'Claude';
				const body = document.createElement('div');
				body.innerHTML = renderMarkdown(m.content);
				box.appendChild(role);
				box.appendChild(body);
				messagesEl.appendChild(box);
			}
		}
		messagesEl.scrollTop = messagesEl.scrollHeight;

		attachmentsEl.innerHTML = '';
		attachments.forEach((att, idx) => {
			const chip = document.createElement('span');
			chip.className = 'att-chip';
			chip.textContent = att.path;
			const rm = document.createElement('button');
			rm.type = 'button';
			rm.textContent = 'x';
			rm.onclick = () => { attachments.splice(idx, 1); render(); };
			chip.appendChild(rm);
			attachmentsEl.appendChild(chip);
		});
		updateModePill();
	}

	async function apiFetchJson(url, init) {
		if (api && typeof api.httpFetch === 'function') {
			const res = await api.httpFetch(url, init);
			let data = {};
			try { data = JSON.parse(res.text || '{}'); } catch {}
			return { ok: Boolean(res.ok), status: res.status || 0, statusText: res.statusText || '', data, text: res.text || '' };
		}
		const res = await fetch(url, init);
		const text = await res.text();
		let data = {};
		try { data = JSON.parse(text || '{}'); } catch {}
		return { ok: res.ok, status: res.status, statusText: res.statusText, data, text };
	}

	async function handleSlashCommand(input) {
		const trimmed = input.trim();
		if (trimmed === '/help') {
			return 'Available workspace commands:\\n- /ls [path]: list files in vibeOS filesystem\\n- /read <path>: read a file from vibeOS filesystem\\n- /run <cmd>: run a shell command in vibeOS kernel\\n- /web: open https://claude.ai in an Electron window\\n- /terminal [dir]: open a vibeOS terminal\\n- /clear: start a fresh chat';
		}
		if (trimmed === '/web') {
			if (api) await api.openWebWindow('Claude.ai', 'https://claude.ai');
			return 'Opened https://claude.ai in an Electron window.';
		}
		if (trimmed.startsWith('/terminal')) {
			const cwd = trimmed.slice(9).trim() || '/home/user';
			if (api) api.openTerminal(cwd);
			return 'Opened vibeOS terminal at ' + cwd + '.';
		}
		if (trimmed === '/clear') {
			createChat();
			return null;
		}
		if (trimmed === '/ls' || trimmed.startsWith('/ls ')) {
			const target = trimmed.slice(3).trim() || '/home/user';
			const entries = await api.fs.readdir(target);
			if (!entries.length) return target + ' is empty.';
			return 'Listing ' + target + ':\\n' + entries.map((e) => (e.isDirectory ? '[dir]  ' : '[file] ') + e.name).join('\\n');
		}
		if (trimmed.startsWith('/read ')) {
			const target = trimmed.slice(6).trim();
			const content = await api.fs.readFile(target);
			return 'File ' + target + ':\\n\`\`\`\\n' + content.slice(0, 6000) + '\\n\`\`\`';
		}
		if (trimmed.startsWith('/run ')) {
			const cmd = trimmed.slice(5).trim();
			if (!cmd) return 'Usage: /run <command>';
			const res = await api.execCommand(cmd, browseCwd);
			const out = [res.stdout, res.stderr].filter(Boolean).join('\\n').trim() || '(no output)';
			return '$ ' + cmd + ' (exit ' + res.code + '):\\n\`\`\`\\n' + out.slice(0, 6000) + '\\n\`\`\`';
		}
		return undefined;
	}

	async function sendMessage(rawText) {
		const text = rawText.trim();
		if (!text || busy) return;
		const chat = activeChat();
		if (!chat) return;

		let fullPrompt = text;
		if (attachments.length > 0) {
			const blocks = attachments.map((a) => 'File: ' + a.path + '\\n\`\`\`\\n' + a.content.slice(0, 8000) + '\\n\`\`\`').join('\\n\\n');
			fullPrompt = blocks + '\\n\\n' + text;
			attachments = [];
		}

		if (chat.title === 'New chat') {
			chat.title = text.slice(0, 36);
		}
		chat.messages.push({ role: 'user', content: text });
		render();

		busy = true;
		sendBtn.disabled = true;
		statusEl.textContent = 'Thinking...';

		try {
			const slashReply = await handleSlashCommand(text);
			if (slashReply === null) return;
			if (slashReply !== undefined) {
				chat.messages.push({ role: 'assistant', content: slashReply });
				saveChats();
				render();
				return;
			}

			const key = getApiKey();
			if (!key) {
				chat.messages.push({
					role: 'assistant',
					content: 'No Anthropic API key is configured yet.\\n\\nTo get live Claude responses:\\n1. Click "API Settings" in the sidebar and enter your Anthropic API key (sk-ant-...), OR\\n2. Click "Launch claude.ai" at the top right to sign in to claude.ai directly.\\n\\nMeanwhile, try /ls /home/user or /read <file> to inspect your vibeOS workspace.',
				});
				saveChats();
				render();
				return;
			}

			const history = chat.messages
				.filter((m) => m.role === 'user' || m.role === 'assistant')
				.slice(-14)
				.map((m, idx, arr) => ({
					role: m.role,
					content: idx === arr.length - 1 ? fullPrompt : m.content,
				}));

			const res = await apiFetchJson(getApiBase() + '/v1/messages', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					'x-api-key': key,
					'anthropic-version': '2023-06-01',
				},
				body: JSON.stringify({
					model: modelEl.value,
					max_tokens: 2048,
					messages: history,
				}),
			});

			const data = res.data || {};
			if (!res.ok) {
				const errMsg = (data && data.error && data.error.message) || ('HTTP ' + res.status);
				throw new Error(errMsg);
			}
			const reply = Array.isArray(data.content)
				? data.content.filter((b) => b.type === 'text').map((b) => b.text).join('\\n')
				: JSON.stringify(data);
			chat.messages.push({ role: 'assistant', content: reply || '(empty response)' });
			saveChats();
			render();
		} catch (err) {
			chat.messages.push({
				role: 'assistant',
				content: 'Request error: ' + (err && err.message ? err.message : String(err)),
			});
			saveChats();
			render();
		} finally {
			busy = false;
			sendBtn.disabled = false;
			statusEl.textContent = 'Ready';
		}
	}

	document.getElementById('new-chat-btn').onclick = () => createChat();
	document.getElementById('open-web-btn').onclick = () => api && api.openWebWindow('Claude.ai', 'https://claude.ai');
	document.getElementById('web-launch-btn').onclick = () => api && api.openWebWindow('Claude.ai', 'https://claude.ai');
	document.getElementById('open-term-btn').onclick = () => api && api.openTerminal('/home/user');

	const settingsModal = document.getElementById('settings-modal');
	const apiKeyInput = document.getElementById('api-key-input');
	const apiBaseInput = document.getElementById('api-base-input');
	document.getElementById('settings-btn').onclick = () => {
		apiKeyInput.value = getApiKey();
		apiBaseInput.value = getApiBase();
		settingsModal.classList.remove('hidden');
	};
	document.getElementById('settings-cancel').onclick = () => settingsModal.classList.add('hidden');
	document.getElementById('settings-save').onclick = () => {
		localStorage.setItem(STORE_KEY, apiKeyInput.value.trim());
		localStorage.setItem(STORE_BASE, apiBaseInput.value.trim() || 'https://api.anthropic.com');
		settingsModal.classList.add('hidden');
		updateModePill();
	};

	const fileModal = document.getElementById('file-modal');
	const fileListEl = document.getElementById('file-browser-list');
	const fileCwdEl = document.getElementById('file-cwd');
	async function refreshFilePicker() {
		fileCwdEl.textContent = browseCwd;
		fileListEl.innerHTML = '<div class="fb-row">Loading...</div>';
		try {
			const entries = await api.fs.readdir(browseCwd);
			fileListEl.innerHTML = '';
			for (const entry of entries) {
				const row = document.createElement('div');
				row.className = 'fb-row';
				row.textContent = (entry.isDirectory ? '[dir] ' : '      ') + entry.name;
				row.onclick = async () => {
					if (entry.isDirectory) {
						browseCwd = entry.path;
						await refreshFilePicker();
					} else {
						const content = await api.fs.readFile(entry.path);
						attachments.push({ path: entry.path, content });
						fileModal.classList.add('hidden');
						render();
					}
				};
				fileListEl.appendChild(row);
			}
			if (!entries.length) {
				fileListEl.innerHTML = '<div class="fb-row">(empty directory)</div>';
			}
		} catch (err) {
			fileListEl.innerHTML = '<div class="fb-row">Error: ' + escapeHtml(err.message || err) + '</div>';
		}
	}
	document.getElementById('attach-file-btn').onclick = () => {
		fileModal.classList.remove('hidden');
		void refreshFilePicker();
	};
	document.getElementById('file-up-btn').onclick = () => {
		const idx = browseCwd.lastIndexOf('/');
		browseCwd = idx <= 0 ? '/' : browseCwd.slice(0, idx);
		void refreshFilePicker();
	};
	document.getElementById('file-cancel').onclick = () => fileModal.classList.add('hidden');

	document.getElementById('composer').addEventListener('submit', (ev) => {
		ev.preventDefault();
		const val = promptEl.value;
		promptEl.value = '';
		void sendMessage(val);
	});
	promptEl.addEventListener('keydown', (ev) => {
		if (ev.key === 'Enter' && !ev.shiftKey) {
			ev.preventDefault();
			const val = promptEl.value;
			promptEl.value = '';
			void sendMessage(val);
		}
	});

	loadChats();
	render();
})();
`;

	return {
		'package.json': pkg,
		'main.js': createMainJs({
			title: 'Claude',
			width: 1080,
			height: 720,
			backgroundColor: '#1c1b18',
			appId: 'claude',
		}),
		'preload.js': createPreloadJs('claudeDesktop'),
		'index.html': indexHtml,
		'styles.css': stylesCss,
		'renderer.js': rendererJs,
	};
}

// ============================================================================
// App 2: Antigravity 2.0
// ============================================================================
function buildAntigravityFiles() {
	const pkg = JSON.stringify({
		name: 'antigravity-2.0',
		productName: 'Antigravity 2.0',
		version: '2.0.0',
		main: 'main.js',
	}, null, 2);

	const indexHtml = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Antigravity 2.0</title>
<link rel="stylesheet" href="styles.css">
</head>
<body>
<div class="ide">
	<header class="header">
		<div class="header-left">
			<span class="ag-badge">AG 2.0</span>
			<span class="header-title">Antigravity 2.0</span>
			<span id="ws-path" class="ws-path">/home/user</span>
		</div>
		<div class="header-actions">
			<button id="btn-new-file" class="tb-btn" type="button">+ File</button>
			<button id="btn-save" class="tb-btn primary" type="button">Save</button>
			<button id="btn-terminal" class="tb-btn" type="button">Terminal</button>
			<button id="btn-vscode" class="tb-btn" type="button">Open VS Code</button>
			<button id="btn-settings" class="tb-btn" type="button">Models &amp; Keys</button>
		</div>
	</header>
	<div class="workbench">
		<aside class="explorer">
			<div class="pane-head">
				<span>EXPLORER</span>
				<div class="pane-head-btns">
					<button id="btn-up" class="mini-btn" type="button" title="Parent directory">..</button>
					<button id="btn-refresh" class="mini-btn" type="button" title="Refresh">R</button>
				</div>
			</div>
			<div id="tree" class="tree"></div>
		</aside>
		<section class="editor-pane">
			<div id="tabs" class="tabs"></div>
			<div class="editor-wrap">
				<textarea id="code-editor" spellcheck="false" placeholder="Select a file from the Explorer or click + File to start editing in your vibeOS workspace..."></textarea>
			</div>
			<div class="statusbar">
				<span id="status-file">No file open</span>
				<span id="status-pos">Ln 1, Col 1</span>
			</div>
		</section>
		<aside class="agent-pane">
			<div class="pane-head">
				<span>ANTIGRAVITY AGENT</span>
				<select id="ag-model" class="mini-select" aria-label="Agent Model">
					<option value="gemini-2.5-pro">Gemini 2.5 Pro</option>
					<option value="gemini-2.5-flash">Gemini 2.5 Flash</option>
					<option value="claude-sonnet-4-5">Claude Sonnet 4.5</option>
					<option value="gpt-4.1">GPT-4.1</option>
				</select>
			</div>
			<div id="agent-log" class="agent-log"></div>
			<form id="agent-form" class="agent-form">
				<label class="ctx-toggle">
					<input id="include-file-ctx" type="checkbox" checked>
					<span>Include active editor file as context</span>
				</label>
				<textarea id="agent-input" rows="3" placeholder="Ask Antigravity to inspect, refactor, or explain... (/ls, /open <path>, /write <path>, /terminal)"></textarea>
				<div class="agent-form-bar">
					<span id="agent-status" class="muted-sm">Workspace Tools Ready</span>
					<button id="agent-send" class="tb-btn primary" type="submit">Run</button>
				</div>
			</form>
		</aside>
	</div>
</div>

<div id="ag-settings" class="modal hidden" role="dialog" aria-modal="true">
	<div class="modal-card">
		<h3>Antigravity 2.0 Model Providers</h3>
		<p class="muted-sm">Configure a Gemini, Anthropic, or OpenAI-compatible API key for cloud agent turns. Local workspace file tools work offline without a key.</p>
		<label class="field">
			<span>Provider</span>
			<select id="ag-provider">
				<option value="gemini">Google Gemini API</option>
				<option value="anthropic">Anthropic API</option>
				<option value="openai">OpenAI / Compatible API</option>
			</select>
		</label>
		<label class="field">
			<span>API Key</span>
			<input id="ag-key" type="password" placeholder="API key">
		</label>
		<label class="field">
			<span>Base URL (optional, for OpenAI-compatible)</span>
			<input id="ag-base" type="text" placeholder="https://api.openai.com/v1">
		</label>
		<div class="modal-actions">
			<button id="ag-cancel" class="tb-btn" type="button">Cancel</button>
			<button id="ag-save" class="tb-btn primary" type="button">Save</button>
		</div>
	</div>
</div>

<script src="renderer.js"></script>
</body>
</html>`;

	const stylesCss = `* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; height: 100%; background: #0f1117; color: #e6e8f0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; font-size: 13px; }
.ide { display: flex; flex-direction: column; height: 100%; width: 100%; overflow: hidden; }
.header { height: 42px; background: #151821; border-bottom: 1px solid #242938; display: flex; align-items: center; justify-content: space-between; padding: 0 12px; gap: 10px; flex-shrink: 0; }
.header-left, .header-actions { display: flex; align-items: center; gap: 8px; }
.ag-badge { background: linear-gradient(135deg, #7c6af7, #38bdf8); color: #0b0d14; font-weight: 800; font-size: 11px; padding: 3px 7px; border-radius: 6px; letter-spacing: 0.03em; }
.header-title { font-weight: 600; font-size: 14px; }
.ws-path { font-family: ui-monospace, monospace; font-size: 12px; color: #8c96b0; background: #1c2030; padding: 2px 8px; border-radius: 5px; }
.tb-btn { background: #1e2333; color: #dce1f0; border: 1px solid #2d344a; border-radius: 6px; padding: 5px 10px; font-size: 12px; cursor: pointer; }
.tb-btn:hover { background: #272e42; }
.tb-btn.primary { background: #7c6af7; border-color: #7c6af7; color: #fff; font-weight: 600; }
.tb-btn.primary:hover { background: #8f7ffa; }
.workbench { flex: 1; display: flex; min-height: 0; overflow: hidden; }
.explorer { width: 224px; background: #131620; border-right: 1px solid #242938; display: flex; flex-direction: column; flex-shrink: 0; }
.pane-head { height: 34px; padding: 0 10px; border-bottom: 1px solid #222736; display: flex; align-items: center; justify-content: space-between; font-size: 11px; font-weight: 700; letter-spacing: 0.06em; color: #8f99b3; flex-shrink: 0; }
.pane-head-btns { display: flex; gap: 4px; }
.mini-btn { background: #1d2232; color: #c7cee3; border: 1px solid #2e354d; border-radius: 4px; padding: 1px 6px; cursor: pointer; font-size: 11px; }
.mini-select { background: #1d2232; color: #e6e8f0; border: 1px solid #2e354d; border-radius: 5px; padding: 2px 6px; font-size: 11px; }
.tree { flex: 1; overflow-y: auto; padding: 6px 0; }
.tree-row { padding: 5px 12px; cursor: pointer; display: flex; align-items: center; gap: 7px; color: #cfd5e6; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tree-row:hover { background: #1c2130; }
.tree-row.active { background: #262c42; color: #fff; }
.tree-icon { font-family: ui-monospace, monospace; font-size: 11px; color: #7c6af7; width: 18px; flex-shrink: 0; }
.editor-pane { flex: 1; display: flex; flex-direction: column; min-width: 0; background: #0f1117; }
.tabs { height: 34px; background: #141722; border-bottom: 1px solid #222736; display: flex; align-items: center; overflow-x: auto; flex-shrink: 0; }
.tab { height: 100%; padding: 0 12px; display: inline-flex; align-items: center; gap: 8px; border-right: 1px solid #222736; cursor: pointer; color: #9aa3bc; font-size: 12px; }
.tab.active { background: #0f1117; color: #fff; border-top: 2px solid #7c6af7; }
.tab-close { background: transparent; border: 0; color: #8f99b3; cursor: pointer; font-size: 12px; padding: 0 2px; }
.editor-wrap { flex: 1; display: flex; min-height: 0; }
#code-editor { flex: 1; width: 100%; height: 100%; background: #0f1117; color: #e6e8f0; border: 0; padding: 14px 16px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 13px; line-height: 1.55; resize: none; outline: none; tab-size: 2; }
.statusbar { height: 24px; background: #151821; border-top: 1px solid #242938; display: flex; align-items: center; justify-content: space-between; padding: 0 12px; font-size: 11px; color: #8f99b3; font-family: ui-monospace, monospace; }
.agent-pane { width: 340px; background: #131620; border-left: 1px solid #242938; display: flex; flex-direction: column; flex-shrink: 0; }
.agent-log { flex: 1; overflow-y: auto; padding: 12px; display: flex; flex-direction: column; gap: 10px; }
.ag-msg { padding: 10px 12px; border-radius: 9px; line-height: 1.5; white-space: pre-wrap; word-break: break-word; font-size: 12.5px; }
.ag-msg.user { background: #1e2336; border: 1px solid #2e3652; }
.ag-msg.assistant { background: #171b27; border: 1px solid #262c3f; }
.ag-role { font-size: 10.5px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: #a78bfa; margin-bottom: 4px; }
.ag-msg.user .ag-role { color: #38bdf8; }
.ag-msg pre { background: #0c0e14; border: 1px solid #23283a; border-radius: 6px; padding: 8px; overflow-x: auto; font-family: ui-monospace, monospace; font-size: 12px; margin: 6px 0; }
.apply-btn { margin-top: 6px; background: #262d45; color: #c4b5fd; border: 1px solid #4338ca; border-radius: 5px; padding: 3px 8px; font-size: 11px; cursor: pointer; }
.agent-form { border-top: 1px solid #222736; padding: 10px; display: flex; flex-direction: column; gap: 8px; }
.ctx-toggle { display: flex; align-items: center; gap: 6px; font-size: 11.5px; color: #9aa3bc; }
#agent-input { width: 100%; background: #0f1117; color: #e6e8f0; border: 1px solid #2b3248; border-radius: 8px; padding: 8px 10px; font: inherit; resize: none; outline: none; }
#agent-input:focus { border-color: #7c6af7; }
.agent-form-bar { display: flex; align-items: center; justify-content: space-between; }
.muted-sm { font-size: 11.5px; color: #8c96b0; margin: 0; }
.modal { position: fixed; inset: 0; background: rgba(0,0,0,0.68); display: flex; align-items: center; justify-content: center; z-index: 50; }
.modal.hidden { display: none; }
.modal-card { width: 420px; max-width: 92vw; background: #171b27; border: 1px solid #2e354d; border-radius: 12px; padding: 18px; display: flex; flex-direction: column; gap: 12px; }
.modal-card h3 { margin: 0; font-size: 15px; }
.field { display: flex; flex-direction: column; gap: 5px; font-size: 12px; color: #cbd2e6; }
.field input, .field select { background: #0f1117; border: 1px solid #2e354d; border-radius: 6px; padding: 7px 9px; color: #e6e8f0; font: inherit; }
.modal-actions { display: flex; justify-content: flex-end; gap: 8px; }
`;

	const rendererJs = `'use strict';
(function () {
	const api = window.antigravityDesktop;
	const STORE_PROV = 'vibeos.ag.provider.v1';
	const STORE_KEY = 'vibeos.ag.key.v1';
	const STORE_BASE = 'vibeos.ag.base.v1';

	let cwd = (api && api.fs && api.fs.homeDir()) || '/home/user';
	let openTabs = []; // { path, name, content, dirty }
	let activePath = null;
	let agentMessages = [
		{
			role: 'assistant',
			content: 'Antigravity 2.0 ready on vibeOS.\\n\\nBrowse and edit files in your live /home/user workspace on the left, or run agent commands here:\\n- /ls [path]\\n- /open <path>\\n- /write <path> <text>\\n- /terminal\\n\\nAdd a Gemini, Anthropic, or OpenAI key in "Models & Keys" for full cloud agent turns.',
		},
	];

	const wsPathEl = document.getElementById('ws-path');
	const treeEl = document.getElementById('tree');
	const tabsEl = document.getElementById('tabs');
	const editorEl = document.getElementById('code-editor');
	const statusFileEl = document.getElementById('status-file');
	const statusPosEl = document.getElementById('status-pos');
	const agentLogEl = document.getElementById('agent-log');
	const agentInputEl = document.getElementById('agent-input');
	const agentStatusEl = document.getElementById('agent-status');
	const agentModelEl = document.getElementById('ag-model');
	const includeCtxEl = document.getElementById('include-file-ctx');

	function activeTab() {
		return openTabs.find((t) => t.path === activePath) || null;
	}

	async function loadTree() {
		wsPathEl.textContent = cwd;
		treeEl.innerHTML = '<div class="tree-row">Loading...</div>';
		try {
			const entries = await api.fs.readdir(cwd);
			treeEl.innerHTML = '';
			for (const entry of entries) {
				const row = document.createElement('div');
				row.className = 'tree-row' + (entry.path === activePath ? ' active' : '');
				const ic = document.createElement('span');
				ic.className = 'tree-icon';
				ic.textContent = entry.isDirectory ? 'D' : 'F';
				const nm = document.createElement('span');
				nm.textContent = entry.name;
				row.appendChild(ic);
				row.appendChild(nm);
				row.onclick = () => {
					if (entry.isDirectory) {
						cwd = entry.path;
						void loadTree();
					} else {
						void openFile(entry.path);
					}
				};
				treeEl.appendChild(row);
			}
			if (!entries.length) treeEl.innerHTML = '<div class="tree-row">(empty)</div>';
		} catch (err) {
			treeEl.innerHTML = '<div class="tree-row">Error: ' + (err.message || err) + '</div>';
		}
	}

	async function openFile(filePath) {
		const existing = openTabs.find((t) => t.path === filePath);
		if (existing) {
			activePath = existing.path;
			renderEditor();
			void loadTree();
			return;
		}
		const content = await api.fs.readFile(filePath);
		const name = filePath.split('/').pop() || filePath;
		openTabs.push({ path: filePath, name, content, dirty: false });
		activePath = filePath;
		renderEditor();
		void loadTree();
	}

	async function saveActiveFile() {
		const tab = activeTab();
		if (!tab) return;
		tab.content = editorEl.value;
		await api.fs.writeFile(tab.path, tab.content);
		tab.dirty = false;
		statusFileEl.textContent = 'Saved ' + tab.path;
		renderTabs();
	}

	function renderTabs() {
		tabsEl.innerHTML = '';
		for (const tab of openTabs) {
			const el = document.createElement('div');
			el.className = 'tab' + (tab.path === activePath ? ' active' : '');
			const label = document.createElement('span');
			label.textContent = tab.name + (tab.dirty ? ' *' : '');
			const close = document.createElement('button');
			close.className = 'tab-close';
			close.type = 'button';
			close.textContent = 'x';
			close.onclick = (ev) => {
				ev.stopPropagation();
				openTabs = openTabs.filter((t) => t.path !== tab.path);
				if (activePath === tab.path) activePath = openTabs[0] ? openTabs[0].path : null;
				renderEditor();
			};
			el.onclick = () => { activePath = tab.path; renderEditor(); };
			el.appendChild(label);
			el.appendChild(close);
			tabsEl.appendChild(el);
		}
	}

	function renderEditor() {
		renderTabs();
		const tab = activeTab();
		if (tab) {
			editorEl.value = tab.content;
			editorEl.disabled = false;
			statusFileEl.textContent = tab.path + (tab.dirty ? ' (modified)' : '');
		} else {
			editorEl.value = '';
			editorEl.disabled = true;
			statusFileEl.textContent = 'No file open';
		}
	}

	editorEl.addEventListener('input', () => {
		const tab = activeTab();
		if (!tab) return;
		tab.content = editorEl.value;
		tab.dirty = true;
		statusFileEl.textContent = tab.path + ' (modified)';
		renderTabs();
	});

	editorEl.addEventListener('keydown', (ev) => {
		if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 's') {
			ev.preventDefault();
			void saveActiveFile();
		} else if (ev.key === 'Tab') {
			ev.preventDefault();
			const s = editorEl.selectionStart;
			const e = editorEl.selectionEnd;
			editorEl.value = editorEl.value.slice(0, s) + '  ' + editorEl.value.slice(e);
			editorEl.selectionStart = editorEl.selectionEnd = s + 2;
		}
	});

	editorEl.addEventListener('keyup', () => {
		const upTo = editorEl.value.slice(0, editorEl.selectionStart);
		const lines = upTo.split('\\n');
		statusPosEl.textContent = 'Ln ' + lines.length + ', Col ' + (lines[lines.length - 1].length + 1);
	});

	function renderAgent() {
		agentLogEl.innerHTML = '';
		for (const msg of agentMessages) {
			const card = document.createElement('div');
			card.className = 'ag-msg ' + msg.role;
			const role = document.createElement('div');
			role.className = 'ag-role';
			role.textContent = msg.role === 'user' ? 'You' : 'Antigravity';
			const body = document.createElement('div');
			body.textContent = msg.content;
			card.appendChild(role);
			card.appendChild(body);
			const codeMatch = msg.role === 'assistant' && msg.content.match(/\`\`\`(?:[a-z0-9_-]*)\\n([\\s\\S]*?)\`\`\`/i);
			if (codeMatch && activeTab()) {
				const apply = document.createElement('button');
				apply.className = 'apply-btn';
				apply.type = 'button';
				apply.textContent = 'Apply code block to active file';
				apply.onclick = () => {
					const tab = activeTab();
					if (!tab) return;
					tab.content = codeMatch[1];
					tab.dirty = true;
					renderEditor();
				};
				card.appendChild(apply);
			}
			agentLogEl.appendChild(card);
		}
		agentLogEl.scrollTop = agentLogEl.scrollHeight;
	}

	async function apiFetchJson(url, init) {
		if (api && typeof api.httpFetch === 'function') {
			const res = await api.httpFetch(url, init);
			let data = {};
			try { data = JSON.parse(res.text || '{}'); } catch {}
			return { ok: Boolean(res.ok), status: res.status || 0, statusText: res.statusText || '', data, text: res.text || '' };
		}
		const res = await fetch(url, init);
		const text = await res.text();
		let data = {};
		try { data = JSON.parse(text || '{}'); } catch {}
		return { ok: res.ok, status: res.status, statusText: res.statusText, data, text };
	}

	async function callCloudModel(promptText) {
		const provider = localStorage.getItem(STORE_PROV) || 'gemini';
		const key = (localStorage.getItem(STORE_KEY) || '').trim();
		const base = (localStorage.getItem(STORE_BASE) || '').trim().replace(/\\/+$/, '');
		if (!key) return null;

		if (provider === 'gemini') {
			const model = agentModelEl.value.startsWith('gemini') ? agentModelEl.value : 'gemini-2.5-flash';
			const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent?key=' + encodeURIComponent(key);
			const res = await apiFetchJson(url, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ contents: [{ parts: [{ text: promptText }] }] }),
			});
			const data = res.data || {};
			if (!res.ok) throw new Error((data.error && data.error.message) || ('HTTP ' + res.status));
			const parts = data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts;
			return Array.isArray(parts) ? parts.map((p) => p.text || '').join('') : JSON.stringify(data);
		}

		if (provider === 'anthropic') {
			const model = agentModelEl.value.startsWith('claude') ? agentModelEl.value : 'claude-sonnet-4-5';
			const res = await apiFetchJson((base || 'https://api.anthropic.com') + '/v1/messages', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					'x-api-key': key,
					'anthropic-version': '2023-06-01',
				},
				body: JSON.stringify({ model, max_tokens: 2048, messages: [{ role: 'user', content: promptText }] }),
			});
			const data = res.data || {};
			if (!res.ok) throw new Error((data.error && data.error.message) || ('HTTP ' + res.status));
			return Array.isArray(data.content) ? data.content.map((b) => b.text || '').join('') : JSON.stringify(data);
		}

		const model = agentModelEl.value;
		const res = await apiFetchJson((base || 'https://api.openai.com/v1') + '/chat/completions', {
			method: 'POST',
			headers: { 'content-type': 'application/json', 'authorization': 'Bearer ' + key },
			body: JSON.stringify({ model, messages: [{ role: 'user', content: promptText }] }),
		});
		const data = res.data || {};
		if (!res.ok) throw new Error((data.error && data.error.message) || ('HTTP ' + res.status));
		return (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '';
	}

	async function runAgentTurn(raw) {
		const text = raw.trim();
		if (!text) return;
		agentMessages.push({ role: 'user', content: text });
		renderAgent();
		agentStatusEl.textContent = 'Running...';

		try {
			if (text === '/ls' || text.startsWith('/ls ')) {
				const dir = text.slice(3).trim() || cwd;
				const entries = await api.fs.readdir(dir);
				agentMessages.push({
					role: 'assistant',
					content: dir + ':\\n' + entries.map((e) => (e.isDirectory ? '[dir]  ' : '[file] ') + e.name).join('\\n'),
				});
			} else if (text.startsWith('/open ')) {
				const target = text.slice(6).trim();
				await openFile(target);
				agentMessages.push({ role: 'assistant', content: 'Opened ' + target + ' in the editor.' });
			} else if (text.startsWith('/write ')) {
				const rest = text.slice(7).trim();
				const sp = rest.indexOf(' ');
				if (sp === -1) throw new Error('Usage: /write <path> <content>');
				const target = rest.slice(0, sp).trim();
				const content = rest.slice(sp + 1);
				await api.fs.writeFile(target, content);
				await loadTree();
				await openFile(target);
				agentMessages.push({ role: 'assistant', content: 'Wrote ' + target + ' and opened it in the editor.' });
			} else if (text.startsWith('/run ')) {
				const cmd = text.slice(5).trim();
				if (!cmd) throw new Error('Usage: /run <command>');
				const res = await api.execCommand(cmd, cwd);
				const out = [res.stdout, res.stderr].filter(Boolean).join('\\n').trim() || '(no output)';
				agentMessages.push({
					role: 'assistant',
					content: '$ ' + cmd + ' (exit ' + res.code + '):\\n' + out.slice(0, 6000),
				});
			} else if (text.startsWith('/terminal')) {
				api.openTerminal(cwd);
				agentMessages.push({ role: 'assistant', content: 'Launched vibeOS terminal at ' + cwd + '.' });
			} else {
				const tab = activeTab();
				let prompt = text;
				if (includeCtxEl.checked && tab) {
					prompt = 'Active file: ' + tab.path + '\\n\`\`\`\\n' + tab.content.slice(0, 8000) + '\\n\`\`\`\\n\\nUser request: ' + text;
				}
				const reply = await callCloudModel(prompt);
				if (reply !== null) {
					agentMessages.push({ role: 'assistant', content: reply });
				} else {
					agentMessages.push({
						role: 'assistant',
						content: 'Configure an API key in "Models & Keys" for cloud completions. Local commands (/ls, /open <path>, /write <path> <text>, /terminal) are active right now.',
					});
				}
			}
		} catch (err) {
			agentMessages.push({ role: 'assistant', content: 'Error: ' + (err.message || err) });
		} finally {
			agentStatusEl.textContent = 'Workspace Tools Ready';
			renderAgent();
		}
	}

	document.getElementById('btn-refresh').onclick = () => void loadTree();
	document.getElementById('btn-up').onclick = () => {
		const idx = cwd.lastIndexOf('/');
		cwd = idx <= 0 ? '/' : cwd.slice(0, idx);
		void loadTree();
	};
	document.getElementById('btn-save').onclick = () => void saveActiveFile();
	document.getElementById('btn-terminal').onclick = () => api && api.openTerminal(cwd);
	document.getElementById('btn-vscode').onclick = () => api && api.openApp('vscode', [cwd]);
	document.getElementById('btn-new-file').onclick = async () => {
		const name = window.prompt('New file name in ' + cwd + ':', 'untitled.txt');
		if (!name || !name.trim()) return;
		const full = (cwd === '/' ? '' : cwd) + '/' + name.trim().replace(/^\\/+/, '');
		await api.fs.writeFile(full, '');
		await loadTree();
		await openFile(full);
	};

	const modal = document.getElementById('ag-settings');
	const provEl = document.getElementById('ag-provider');
	const keyEl = document.getElementById('ag-key');
	const baseEl = document.getElementById('ag-base');
	document.getElementById('btn-settings').onclick = () => {
		provEl.value = localStorage.getItem(STORE_PROV) || 'gemini';
		keyEl.value = localStorage.getItem(STORE_KEY) || '';
		baseEl.value = localStorage.getItem(STORE_BASE) || '';
		modal.classList.remove('hidden');
	};
	document.getElementById('ag-cancel').onclick = () => modal.classList.add('hidden');
	document.getElementById('ag-save').onclick = () => {
		localStorage.setItem(STORE_PROV, provEl.value);
		localStorage.setItem(STORE_KEY, keyEl.value.trim());
		localStorage.setItem(STORE_BASE, baseEl.value.trim());
		modal.classList.add('hidden');
	};

	document.getElementById('agent-form').addEventListener('submit', (ev) => {
		ev.preventDefault();
		const val = agentInputEl.value;
		agentInputEl.value = '';
		void runAgentTurn(val);
	});
	agentInputEl.addEventListener('keydown', (ev) => {
		if (ev.key === 'Enter' && !ev.shiftKey) {
			ev.preventDefault();
			const val = agentInputEl.value;
			agentInputEl.value = '';
			void runAgentTurn(val);
		}
	});

	renderEditor();
	renderAgent();
	void loadTree();
})();
`;

	return {
		'package.json': pkg,
		'main.js': createMainJs({
			title: 'Antigravity 2.0',
			width: 1180,
			height: 760,
			backgroundColor: '#0f1117',
			appId: 'antigravity',
		}),
		'preload.js': createPreloadJs('antigravityDesktop'),
		'index.html': indexHtml,
		'styles.css': stylesCss,
		'renderer.js': rendererJs,
	};
}

// ============================================================================
// App 3: OpenCode
// ============================================================================
function buildOpenCodeFiles() {
	const pkg = JSON.stringify({
		name: 'opencode-desktop',
		productName: 'OpenCode',
		version: '1.0.0',
		main: 'main.js',
	}, null, 2);

	const indexHtml = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>OpenCode</title>
<link rel="stylesheet" href="styles.css">
</head>
<body>
<div class="shell">
	<aside class="sidebar">
		<div class="brand">
			<span class="logo-box">OC</span>
			<span>opencode</span>
		</div>
		<button id="new-session-btn" class="accent-btn" type="button">+ New Session</button>
		<div class="group-title">Sessions</div>
		<div id="session-list" class="session-list"></div>
		<div class="group-title">Workspace Files</div>
		<div class="ws-controls">
			<button id="ws-up" class="mini-btn" type="button">..</button>
			<span id="ws-cwd" class="ws-cwd">/home/user</span>
		</div>
		<div id="ws-files" class="ws-files"></div>
		<div class="sidebar-bottom">
			<button id="open-term-btn" class="plain-btn" type="button">Open Terminal</button>
			<button id="provider-btn" class="plain-btn" type="button">Provider Config</button>
		</div>
	</aside>
	<main class="main">
		<header class="topbar">
			<div class="topbar-group">
				<select id="provider-select" class="select" aria-label="Provider">
					<option value="anthropic">Anthropic</option>
					<option value="openai">OpenAI</option>
					<option value="gemini">Google Gemini</option>
					<option value="openrouter">OpenRouter</option>
					<option value="custom">Custom OpenAI-Compatible</option>
				</select>
				<input id="model-input" class="model-input" type="text" value="claude-sonnet-4-5" aria-label="Model ID">
			</div>
			<div class="topbar-group">
				<span id="provider-badge" class="badge">Local TUI Mode</span>
			</div>
		</header>
		<div id="stream" class="stream"></div>
		<div id="ctx-chips" class="ctx-chips"></div>
		<form id="prompt-form" class="prompt-form">
			<div class="prompt-row">
				<span class="prompt-sigil">&gt;</span>
				<textarea id="prompt-input" rows="2" placeholder="Ask OpenCode... (/ls, /cat <path>, /clear, /terminal, /help)"></textarea>
				<button id="run-btn" class="accent-btn" type="submit">Send</button>
			</div>
		</form>
	</main>
</div>

<div id="cfg-modal" class="modal hidden" role="dialog" aria-modal="true">
	<div class="modal-card">
		<h3>OpenCode Provider Configuration</h3>
		<p class="muted">Keys are stored locally in vibeOS for the selected provider.</p>
		<label class="field">
			<span>Active Provider</span>
			<input id="cfg-provider-name" type="text" disabled>
		</label>
		<label class="field">
			<span>API Key</span>
			<input id="cfg-key" type="password" placeholder="sk-...">
		</label>
		<label class="field">
			<span>Base URL (optional)</span>
			<input id="cfg-base" type="text" placeholder="Default provider endpoint">
		</label>
		<div class="modal-actions">
			<button id="cfg-cancel" class="plain-btn" type="button">Cancel</button>
			<button id="cfg-save" class="accent-btn" type="button">Save</button>
		</div>
	</div>
</div>

<script src="renderer.js"></script>
</body>
</html>`;

	const stylesCss = `* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; height: 100%; background: #0c0e11; color: #f4f4f5; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 13px; }
.shell { display: flex; height: 100%; width: 100%; overflow: hidden; }
.sidebar { width: 256px; background: #11141a; border-right: 1px solid #222732; display: flex; flex-direction: column; padding: 12px; gap: 8px; flex-shrink: 0; }
.brand { display: flex; align-items: center; gap: 8px; font-weight: 700; font-size: 15px; padding: 2px 4px; }
.logo-box { display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; border-radius: 5px; background: #22c55e; color: #090b0e; font-weight: 800; font-size: 11px; }
.accent-btn { background: #22c55e; color: #08110b; border: 0; border-radius: 6px; padding: 7px 12px; font: inherit; font-weight: 700; cursor: pointer; }
.accent-btn:hover { background: #34d36e; }
.plain-btn { background: #1a1f28; color: #d4d4d8; border: 1px solid #2a3140; border-radius: 6px; padding: 6px 10px; font: inherit; font-size: 12px; cursor: pointer; text-align: left; }
.plain-btn:hover { background: #232a36; }
.group-title { font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.08em; color: #71717a; margin-top: 4px; }
.session-list { max-height: 140px; overflow-y: auto; display: flex; flex-direction: column; gap: 3px; }
.sess-item { padding: 6px 8px; border-radius: 5px; cursor: pointer; color: #a1a1aa; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sess-item:hover { background: #1a1f28; color: #f4f4f5; }
.sess-item.active { background: #1e2620; color: #86efac; border: 1px solid #264231; }
.ws-controls { display: flex; align-items: center; gap: 6px; }
.mini-btn { background: #1a1f28; color: #d4d4d8; border: 1px solid #2a3140; border-radius: 4px; padding: 2px 6px; font: inherit; font-size: 11px; cursor: pointer; }
.ws-cwd { font-size: 11px; color: #a1a1aa; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ws-files { flex: 1; overflow-y: auto; border: 1px solid #1e232d; border-radius: 6px; background: #0d1015; }
.ws-row { padding: 5px 8px; display: flex; align-items: center; justify-content: space-between; gap: 6px; cursor: pointer; border-bottom: 1px solid #151922; font-size: 12px; color: #d4d4d8; }
.ws-row:hover { background: #181d26; }
.ws-add { background: #1b2a21; color: #4ade80; border: 1px solid #264231; border-radius: 4px; padding: 1px 5px; font: inherit; font-size: 10.5px; cursor: pointer; }
.sidebar-bottom { display: flex; flex-direction: column; gap: 6px; border-top: 1px solid #222732; padding-top: 8px; }
.main { flex: 1; display: flex; flex-direction: column; min-width: 0; }
.topbar { height: 46px; border-bottom: 1px solid #222732; display: flex; align-items: center; justify-content: space-between; padding: 0 14px; gap: 10px; background: #101318; flex-shrink: 0; }
.topbar-group { display: flex; align-items: center; gap: 8px; }
.select, .model-input { background: #181c24; color: #f4f4f5; border: 1px solid #2a3140; border-radius: 6px; padding: 5px 8px; font: inherit; font-size: 12px; }
.model-input { width: 210px; }
.badge { font-size: 11px; padding: 3px 8px; border-radius: 999px; background: #1a1f28; color: #a1a1aa; border: 1px solid #2a3140; }
.badge.ready { background: rgba(34, 197, 94, 0.14); color: #86efac; border-color: rgba(34, 197, 94, 0.4); }
.stream { flex: 1; overflow-y: auto; padding: 16px 20px; display: flex; flex-direction: column; gap: 12px; }
.entry { border: 1px solid #202530; border-radius: 8px; padding: 10px 14px; background: #12151b; white-space: pre-wrap; word-break: break-word; line-height: 1.55; }
.entry.user { border-color: #293342; background: #161b24; }
.entry-head { font-size: 11px; font-weight: 700; color: #22c55e; margin-bottom: 5px; }
.entry.user .entry-head { color: #60a5fa; }
.ctx-chips { display: flex; flex-wrap: wrap; gap: 6px; padding: 0 20px 6px; }
.ctx-chip { display: inline-flex; align-items: center; gap: 6px; background: #17231c; border: 1px solid #264231; color: #86efac; border-radius: 5px; padding: 2px 8px; font-size: 11.5px; }
.ctx-chip button { background: transparent; border: 0; color: #86efac; cursor: pointer; font: inherit; }
.prompt-form { border-top: 1px solid #222732; padding: 10px 16px; background: #101318; }
.prompt-row { display: flex; align-items: flex-end; gap: 10px; }
.prompt-sigil { color: #22c55e; font-weight: 800; font-size: 16px; padding-bottom: 8px; }
#prompt-input { flex: 1; background: #171b22; color: #f4f4f5; border: 1px solid #2a3140; border-radius: 7px; padding: 8px 10px; font: inherit; resize: none; outline: none; }
#prompt-input:focus { border-color: #22c55e; }
.modal { position: fixed; inset: 0; background: rgba(0,0,0,0.7); display: flex; align-items: center; justify-content: center; z-index: 50; }
.modal.hidden { display: none; }
.modal-card { width: 420px; max-width: 92vw; background: #13171f; border: 1px solid #2a3140; border-radius: 10px; padding: 16px; display: flex; flex-direction: column; gap: 10px; }
.modal-card h3 { margin: 0; font-size: 14px; }
.muted { margin: 0; font-size: 12px; color: #a1a1aa; }
.field { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: #d4d4d8; }
.field input { background: #0c0e11; border: 1px solid #2a3140; border-radius: 6px; padding: 7px 9px; color: #f4f4f5; font: inherit; }
.modal-actions { display: flex; justify-content: flex-end; gap: 8px; }
`;

	const rendererJs = `'use strict';
(function () {
	const api = window.opencodeDesktop;
	const STORE_CFG = 'vibeos.opencode.cfg.v1';
	const DEFAULT_MODELS = {
		anthropic: 'claude-sonnet-4-5',
		openai: 'gpt-4.1',
		gemini: 'gemini-2.5-flash',
		openrouter: 'anthropic/claude-sonnet-4-5',
		custom: 'llama-3.3-70b',
	};

	let cwd = (api && api.fs && api.fs.homeDir()) || '/home/user';
	let sessions = [];
	let activeId = null;
	let ctxFiles = [];

	const sessionListEl = document.getElementById('session-list');
	const wsCwdEl = document.getElementById('ws-cwd');
	const wsFilesEl = document.getElementById('ws-files');
	const providerSel = document.getElementById('provider-select');
	const modelInput = document.getElementById('model-input');
	const badgeEl = document.getElementById('provider-badge');
	const streamEl = document.getElementById('stream');
	const ctxChipsEl = document.getElementById('ctx-chips');
	const promptInput = document.getElementById('prompt-input');

	function readCfg() {
		try { return JSON.parse(localStorage.getItem(STORE_CFG) || '{}'); } catch { return {}; }
	}
	function writeCfg(cfg) {
		try { localStorage.setItem(STORE_CFG, JSON.stringify(cfg)); } catch {}
	}
	function currentProviderCfg() {
		const cfg = readCfg();
		return cfg[providerSel.value] || { key: '', base: '' };
	}

	function updateBadge() {
		const pcfg = currentProviderCfg();
		if (pcfg.key) {
			badgeEl.textContent = providerSel.value + ' ready';
			badgeEl.classList.add('ready');
		} else {
			badgeEl.textContent = 'Local TUI Mode';
			badgeEl.classList.remove('ready');
		}
	}

	function newSession() {
		const s = {
			id: 'oc-' + Date.now().toString(36),
			title: 'session-' + (sessions.length + 1),
			entries: [
				{
					role: 'assistant',
					content: 'OpenCode Desktop ready in ' + cwd + '.\\n\\nAttach workspace files from the left sidebar with "+@", pick any provider above, or run local commands:\\n- /ls [path]\\n- /cat <path>\\n- /terminal\\n- /clear\\n- /help',
				},
			],
		};
		sessions.unshift(s);
		activeId = s.id;
		render();
	}

	function activeSession() {
		return sessions.find((s) => s.id === activeId) || sessions[0];
	}

	async function loadWorkspace() {
		wsCwdEl.textContent = cwd;
		wsFilesEl.innerHTML = '<div class="ws-row">loading...</div>';
		try {
			const entries = await api.fs.readdir(cwd);
			wsFilesEl.innerHTML = '';
			for (const entry of entries) {
				const row = document.createElement('div');
				row.className = 'ws-row';
				const nameSpan = document.createElement('span');
				nameSpan.textContent = (entry.isDirectory ? '[d] ' : '    ') + entry.name;
				row.appendChild(nameSpan);
				if (entry.isDirectory) {
					row.onclick = () => { cwd = entry.path; void loadWorkspace(); };
				} else {
					const btn = document.createElement('button');
					btn.className = 'ws-add';
					btn.type = 'button';
					btn.textContent = '+@';
					btn.onclick = async (ev) => {
						ev.stopPropagation();
						const content = await api.fs.readFile(entry.path);
						if (!ctxFiles.some((f) => f.path === entry.path)) {
							ctxFiles.push({ path: entry.path, content });
							render();
						}
					};
					row.appendChild(btn);
				}
				wsFilesEl.appendChild(row);
			}
		} catch (err) {
			wsFilesEl.innerHTML = '<div class="ws-row">error: ' + (err.message || err) + '</div>';
		}
	}

	function render() {
		sessionListEl.innerHTML = '';
		for (const s of sessions) {
			const div = document.createElement('div');
			div.className = 'sess-item' + (s.id === activeId ? ' active' : '');
			div.textContent = s.title;
			div.onclick = () => { activeId = s.id; render(); };
			sessionListEl.appendChild(div);
		}

		const s = activeSession();
		streamEl.innerHTML = '';
		if (s) {
			for (const e of s.entries) {
				const box = document.createElement('div');
				box.className = 'entry ' + e.role;
				const head = document.createElement('div');
				head.className = 'entry-head';
				head.textContent = e.role === 'user' ? '> user' : 'opencode';
				const body = document.createElement('div');
				body.textContent = e.content;
				box.appendChild(head);
				box.appendChild(body);
				streamEl.appendChild(box);
			}
		}
		streamEl.scrollTop = streamEl.scrollHeight;

		ctxChipsEl.innerHTML = '';
		ctxFiles.forEach((f, idx) => {
			const chip = document.createElement('span');
			chip.className = 'ctx-chip';
			chip.textContent = '@' + f.path;
			const rm = document.createElement('button');
			rm.type = 'button';
			rm.textContent = 'x';
			rm.onclick = () => { ctxFiles.splice(idx, 1); render(); };
			chip.appendChild(rm);
			ctxChipsEl.appendChild(chip);
		});
		updateBadge();
	}

	async function apiFetchJson(url, init) {
		if (api && typeof api.httpFetch === 'function') {
			const res = await api.httpFetch(url, init);
			let data = {};
			try { data = JSON.parse(res.text || '{}'); } catch {}
			return { ok: Boolean(res.ok), status: res.status || 0, statusText: res.statusText || '', data, text: res.text || '' };
		}
		const res = await fetch(url, init);
		const text = await res.text();
		let data = {};
		try { data = JSON.parse(text || '{}'); } catch {}
		return { ok: res.ok, status: res.status, statusText: res.statusText, data, text };
	}

	async function callProvider(promptText) {
		const provider = providerSel.value;
		const model = modelInput.value.trim() || DEFAULT_MODELS[provider];
		const { key, base } = currentProviderCfg();
		if (!key) return null;
		const cleanBase = (base || '').trim().replace(/\\/+$/, '');

		if (provider === 'anthropic') {
			const res = await apiFetchJson((cleanBase || 'https://api.anthropic.com') + '/v1/messages', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					'x-api-key': key,
					'anthropic-version': '2023-06-01',
				},
				body: JSON.stringify({ model, max_tokens: 2048, messages: [{ role: 'user', content: promptText }] }),
			});
			const data = res.data || {};
			if (!res.ok) throw new Error((data.error && data.error.message) || ('HTTP ' + res.status));
			return Array.isArray(data.content) ? data.content.map((b) => b.text || '').join('') : JSON.stringify(data);
		}

		if (provider === 'gemini') {
			const url = (cleanBase || 'https://generativelanguage.googleapis.com') + '/v1beta/models/' + encodeURIComponent(model) + ':generateContent?key=' + encodeURIComponent(key);
			const res = await apiFetchJson(url, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ contents: [{ parts: [{ text: promptText }] }] }),
			});
			const data = res.data || {};
			if (!res.ok) throw new Error((data.error && data.error.message) || ('HTTP ' + res.status));
			const parts = data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts;
			return Array.isArray(parts) ? parts.map((p) => p.text || '').join('') : JSON.stringify(data);
		}

		const endpoint = provider === 'openrouter'
			? (cleanBase || 'https://openrouter.ai/api/v1') + '/chat/completions'
			: (cleanBase || 'https://api.openai.com/v1') + '/chat/completions';
		const res = await apiFetchJson(endpoint, {
			method: 'POST',
			headers: { 'content-type': 'application/json', 'authorization': 'Bearer ' + key },
			body: JSON.stringify({ model, messages: [{ role: 'user', content: promptText }] }),
		});
		const data = res.data || {};
		if (!res.ok) throw new Error((data.error && data.error.message) || ('HTTP ' + res.status));
		return (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '';
	}

	async function runPrompt(raw) {
		const text = raw.trim();
		if (!text) return;
		const s = activeSession();
		s.entries.push({ role: 'user', content: text });
		if (s.title.startsWith('session-')) s.title = text.slice(0, 24);
		render();

		try {
			if (text === '/help') {
				s.entries.push({ role: 'assistant', content: 'Commands: /ls [path], /cat <path>, /run <cmd>, /terminal, /clear, /help' });
			} else if (text === '/clear') {
				newSession();
				return;
			} else if (text.startsWith('/run ')) {
				const cmd = text.slice(5).trim();
				if (!cmd) throw new Error('Usage: /run <command>');
				const res = await api.execCommand(cmd, cwd);
				const out = [res.stdout, res.stderr].filter(Boolean).join('\\n').trim() || '(no output)';
				s.entries.push({ role: 'assistant', content: '$ ' + cmd + ' (exit ' + res.code + '):\\n' + out.slice(0, 6000) });
			} else if (text.startsWith('/terminal')) {
				api.openTerminal(cwd);
				s.entries.push({ role: 'assistant', content: 'Opened vibeOS terminal in ' + cwd });
			} else if (text === '/ls' || text.startsWith('/ls ')) {
				const target = text.slice(3).trim() || cwd;
				const entries = await api.fs.readdir(target);
				s.entries.push({
					role: 'assistant',
					content: entries.map((e) => (e.isDirectory ? '[dir]  ' : '[file] ') + e.name).join('\\n') || '(empty)',
				});
			} else if (text.startsWith('/cat ')) {
				const target = text.slice(5).trim();
				const content = await api.fs.readFile(target);
				s.entries.push({ role: 'assistant', content: content.slice(0, 8000) });
			} else {
				let full = text;
				if (ctxFiles.length) {
					full = ctxFiles.map((f) => 'File @' + f.path + ':\\n' + f.content.slice(0, 6000)).join('\\n\\n') + '\\n\\n' + text;
					ctxFiles = [];
				}
				const reply = await callProvider(full);
				if (reply !== null) {
					s.entries.push({ role: 'assistant', content: reply });
				} else {
					s.entries.push({
						role: 'assistant',
						content: 'No API key set for provider "' + providerSel.value + '". Click "Provider Config" in the sidebar to configure it, or use local commands (/ls, /cat, /terminal).',
					});
				}
			}
		} catch (err) {
			s.entries.push({ role: 'assistant', content: 'error: ' + (err.message || err) });
		}
		render();
	}

	providerSel.onchange = () => {
		modelInput.value = DEFAULT_MODELS[providerSel.value] || '';
		updateBadge();
	};
	document.getElementById('new-session-btn').onclick = () => newSession();
	document.getElementById('open-term-btn').onclick = () => api && api.openTerminal(cwd);
	document.getElementById('ws-up').onclick = () => {
		const idx = cwd.lastIndexOf('/');
		cwd = idx <= 0 ? '/' : cwd.slice(0, idx);
		void loadWorkspace();
	};

	const modal = document.getElementById('cfg-modal');
	const cfgName = document.getElementById('cfg-provider-name');
	const cfgKey = document.getElementById('cfg-key');
	const cfgBase = document.getElementById('cfg-base');
	document.getElementById('provider-btn').onclick = () => {
		const pcfg = currentProviderCfg();
		cfgName.value = providerSel.value;
		cfgKey.value = pcfg.key || '';
		cfgBase.value = pcfg.base || '';
		modal.classList.remove('hidden');
	};
	document.getElementById('cfg-cancel').onclick = () => modal.classList.add('hidden');
	document.getElementById('cfg-save').onclick = () => {
		const cfg = readCfg();
		cfg[providerSel.value] = { key: cfgKey.value.trim(), base: cfgBase.value.trim() };
		writeCfg(cfg);
		modal.classList.add('hidden');
		updateBadge();
	};

	document.getElementById('prompt-form').addEventListener('submit', (ev) => {
		ev.preventDefault();
		const val = promptInput.value;
		promptInput.value = '';
		void runPrompt(val);
	});
	promptInput.addEventListener('keydown', (ev) => {
		if (ev.key === 'Enter' && !ev.shiftKey) {
			ev.preventDefault();
			const val = promptInput.value;
			promptInput.value = '';
			void runPrompt(val);
		}
	});

	newSession();
	void loadWorkspace();
})();
`;

	return {
		'package.json': pkg,
		'main.js': createMainJs({
			title: 'OpenCode',
			width: 1080,
			height: 720,
			backgroundColor: '#0c0e11',
			appId: 'opencode',
		}),
		'preload.js': createPreloadJs('opencodeDesktop'),
		'index.html': indexHtml,
		'styles.css': stylesCss,
		'renderer.js': rendererJs,
	};
}

// Ensures icon PNGs are 8-bit RGBA (vgtk-pixops rejects 16-bit PNGs with "Unsupported PNG format").
function normalizePngTo8BitRgba(pngBytes, maxSize = 128) {
	if (pngBytes.length < 33 || pngBytes.readUInt32BE(0) !== 0x89504e47) return pngBytes;
	let width = 0;
	let height = 0;
	let bitDepth = 8;
	let colorType = 6;
	const idatChunks = [];
	let off = 8;
	while (off + 8 <= pngBytes.length) {
		const len = pngBytes.readUInt32BE(off);
		const type = pngBytes.subarray(off + 4, off + 8).toString('ascii');
		const data = pngBytes.subarray(off + 8, off + 8 + len);
		if (type === 'IHDR') {
			width = data.readUInt32BE(0);
			height = data.readUInt32BE(4);
			bitDepth = data[8];
			colorType = data[9];
		} else if (type === 'IDAT') {
			idatChunks.push(data);
		} else if (type === 'IEND') {
			break;
		}
		off += 12 + len;
	}
	// Already 8-bit RGBA and within size limit.
	if (bitDepth === 8 && colorType === 6 && width <= maxSize && height <= maxSize) {
		return pngBytes;
	}
	if ((bitDepth !== 8 && bitDepth !== 16) || (colorType !== 6 && colorType !== 2)) {
		return pngBytes;
	}
	const channels = colorType === 6 ? 4 : 3;
	const bpp = channels * (bitDepth / 8);
	const stride = width * bpp;
	const raw = inflateSync(Buffer.concat(idatChunks));
	const recon = Buffer.alloc(height * stride);
	const paeth = (a, b, c) => {
		const p = a + b - c;
		const pa = Math.abs(p - a);
		const pb = Math.abs(p - b);
		const pc = Math.abs(p - c);
		return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
	};
	for (let y = 0; y < height; y++) {
		const filter = raw[y * (stride + 1)];
		const rowIn = y * (stride + 1) + 1;
		const rowOut = y * stride;
		for (let x = 0; x < stride; x++) {
			const val = raw[rowIn + x];
			const a = x >= bpp ? recon[rowOut + x - bpp] : 0;
			const b = y > 0 ? recon[rowOut - stride + x] : 0;
			const c = x >= bpp && y > 0 ? recon[rowOut - stride + x - bpp] : 0;
			let out = val;
			if (filter === 1) out = (val + a) & 0xff;
			else if (filter === 2) out = (val + b) & 0xff;
			else if (filter === 3) out = (val + ((a + b) >> 1)) & 0xff;
			else if (filter === 4) out = (val + paeth(a, b, c)) & 0xff;
			recon[rowOut + x] = out;
		}
	}
	// Convert to 8-bit RGBA.
	const rgba = Buffer.alloc(width * height * 4);
	const step = bitDepth === 16 ? 2 : 1;
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const src = y * stride + x * bpp;
			const dst = (y * width + x) * 4;
			rgba[dst] = recon[src];
			rgba[dst + 1] = recon[src + step];
			rgba[dst + 2] = recon[src + step * 2];
			rgba[dst + 3] = channels === 4 ? recon[src + step * 3] : 255;
		}
	}
	// Downscale with box filter if larger than maxSize.
	let outW = width;
	let outH = height;
	let outRgba = rgba;
	if (width > maxSize || height > maxSize) {
		const scale = Math.min(maxSize / width, maxSize / height);
		outW = Math.max(1, Math.round(width * scale));
		outH = Math.max(1, Math.round(height * scale));
		outRgba = Buffer.alloc(outW * outH * 4);
		for (let dy = 0; dy < outH; dy++) {
			const sy0 = Math.floor((dy * height) / outH);
			const sy1 = Math.max(sy0 + 1, Math.floor(((dy + 1) * height) / outH));
			for (let dx = 0; dx < outW; dx++) {
				const sx0 = Math.floor((dx * width) / outW);
				const sx1 = Math.max(sx0 + 1, Math.floor(((dx + 1) * width) / outW));
				let r = 0;
				let g = 0;
				let b = 0;
				let a = 0;
				let count = 0;
				for (let sy = sy0; sy < sy1; sy++) {
					for (let sx = sx0; sx < sx1; sx++) {
						const si = (sy * width + sx) * 4;
						r += rgba[si];
						g += rgba[si + 1];
						b += rgba[si + 2];
						a += rgba[si + 3];
						count++;
					}
				}
				const di = (dy * outW + dx) * 4;
				outRgba[di] = Math.round(r / count);
				outRgba[di + 1] = Math.round(g / count);
				outRgba[di + 2] = Math.round(b / count);
				outRgba[di + 3] = Math.round(a / count);
			}
		}
	}
	return encodePngRgba(outW, outH, outRgba);
}

function stageApp(id, files, iconSourcePath, iconFallbackBytes) {
	const dir = join(outBase, id);
	mkdirSync(dir, { recursive: true });
	const asarBytes = packAsar(files);
	verifyAsar(asarBytes, files);
	const asarPath = join(dir, 'app.asar');
	writeFileSync(asarPath, asarBytes);

	const iconPath = join(dir, 'icon.png');
	if (iconSourcePath && existsSync(iconSourcePath)) {
		writeFileSync(iconPath, normalizePngTo8BitRgba(readFileSync(iconSourcePath), 128));
	} else if (iconFallbackBytes) {
		writeFileSync(iconPath, iconFallbackBytes);
	} else {
		throw new Error(`Missing icon for ${id}`);
	}

	console.log(`Staged public/electron-apps/${id}/app.asar (${asarBytes.length} bytes) + icon.png`);
}

stageApp('claude', buildClaudeFiles(), '/usr/share/icons/hicolor/128x128/apps/claude-desktop.png', null);
stageApp('antigravity', buildAntigravityFiles(), '/home/dev/.local/share/antigravity-patch/icon-2.0.png', null);
stageApp('opencode', buildOpenCodeFiles(), null, generateOpenCodeIcon());
