// Bootstraps the real upstream VS Code 1.149.0 Web Workbench inside vibeOS,
// wiring its filesystem and terminal hooks to the parent desktop host bridge.
const APP_BASE = location.origin + '/electron-apps/vscode/app';
globalThis._VSCODE_FILE_ROOT = APP_BASE + '/out/';

function normalizeFolderPath(raw) {
	if (!raw || typeof raw !== 'string') return '/home/user';
	const cleaned = raw.replace(/\\/g, '/').replace(/\/+$/, '');
	if (!cleaned) return '/';
	return cleaned.startsWith('/') ? cleaned : '/' + cleaned;
}

function getHostBridge() {
	try {
		const params = new URLSearchParams(location.search);
		const sessionId = params.get('session') || '';
		const hosts = window.parent && window.parent.__vibeosVscodeHosts;
		if (hosts && typeof hosts.get === 'function' && sessionId) {
			const bridge = hosts.get(sessionId);
			if (bridge) return bridge;
		}
		if (window.parent && window.parent.__vibeosVscodeHost) {
			return window.parent.__vibeosVscodeHost;
		}
	} catch {
		// Cross-origin or standalone preview fallback.
	}
	return null;
}

async function loadExtensionList() {
	try {
		const res = await fetch(APP_BASE + '/extensions-manifest.json');
		if (res.ok) {
			const data = await res.json();
			if (data && Array.isArray(data.extensions)) {
				return data.extensions;
			}
		}
	} catch {
		// Fall back to minimal extension list.
	}
	return ['theme-defaults', 'theme-modern-icons', 'theme-seti', 'vibeos-fs'];
}

async function boot() {
	const host = getHostBridge();
	const folderPath = normalizeFolderPath(host && host.folder ? host.folder : '/home/user');
	const initialFile = host && typeof host.file === 'string' && host.file ? normalizeFolderPath(host.file) : null;

	const launchTerminal = (cwd) => {
		const targetCwd = typeof cwd === 'string' && cwd ? cwd : folderPath;
		if (host && typeof host.openTerminal === 'function') {
			host.openTerminal(targetCwd);
		}
	};

	// Intercept Ctrl+` and Ctrl+Shift+` to launch vibeOS's real XFCE Terminal.
	window.addEventListener(
		'keydown',
		(event) => {
			if (event.ctrlKey && !event.altKey && !event.metaKey && (event.key === '`' || event.code === 'Backquote')) {
				event.preventDefault();
				event.stopPropagation();
				launchTerminal(folderPath);
			}
		},
		true
	);

	// Load built-in English NLS messages before importing the workbench module.
	await import(APP_BASE + '/out/nls.messages.js');
	const workbench = await import(APP_BASE + '/out/vs/workbench/workbench.web.main.internal.js');
	const { create, URI } = workbench;

	const extensionNames = await loadExtensionList();
	const additionalBuiltinExtensions = extensionNames.map((name) =>
		URI.parse(APP_BASE + '/extensions/' + name)
	);

	const folderUri = URI.from({ scheme: 'vibeos', authority: '', path: folderPath });

	const workbenchOptions = {
		folderUri,
		productConfiguration: {
			nameShort: 'VS Code',
			nameLong: 'Visual Studio Code',
			applicationName: 'code',
			dataFolderName: '.vscode',
			version: '1.149.0',
			commit: 'fd90a6deb021003d28f232fd2199a70348aa3d28',
			quality: 'stable',
			webEndpointUrlTemplate: APP_BASE,
			webviewContentExternalBaseUrlTemplate: APP_BASE + '/out/vs/workbench/contrib/webview/browser/pre/',
		},
		additionalBuiltinExtensions,
		configurationDefaults: {
			'workbench.colorTheme': 'Default Dark Modern',
			'workbench.iconTheme': 'vs-seti',
			'telemetry.telemetryLevel': 'off',
			'security.workspace.trust.enabled': false,
			'workbench.startupEditor': 'none',
		},
		workspaceProvider: {
			workspace: { folderUri },
			trusted: true,
			async open(workspace, options) {
				if (workspace && workspace.folderUri && host && typeof host.openFolder === 'function') {
					host.openFolder(workspace.folderUri.path || '/home/user', Boolean(options && options.reuse));
					return true;
				}
				return false;
			},
		},
		commands: [
			{
				id: 'vibeos.openXfceTerminal',
				label: 'Terminal: Open XFCE Terminal',
				handler: () => launchTerminal(folderPath),
			},
		],
	};

	if (initialFile) {
		workbenchOptions.defaultLayout = {
			editors: [
				{
					uri: URI.from({ scheme: 'vibeos', authority: '', path: initialFile }),
				},
			],
		};
	}

	if (host && typeof host.openExternal === 'function') {
		workbenchOptions.windowIndicator = {
			label: 'vibeOS',
			tooltip: 'Connected to vibeOS kernel filesystem',
		};
	}

	create(document.body, workbenchOptions);

	if (host && typeof host.onReady === 'function') {
		host.onReady();
	}
}

boot().catch((err) => {
	console.error('[vibeos-vscode] failed to boot VS Code Web Workbench:', err);
	const box = document.createElement('pre');
	box.style.cssText =
		'color:#f48771;background:#1e1e1e;padding:20px;margin:0;font:13px/1.5 monospace;white-space:pre-wrap;';
	box.textContent = 'Failed to start Visual Studio Code:\n' + (err && err.stack ? err.stack : String(err));
	document.body.appendChild(box);
});
