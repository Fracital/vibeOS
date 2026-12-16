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
	// Route cross-origin https:// requests (extension gallery, etc.) through vibeOS Wisp
	// so VS Code does not hit browser CORS blocks.
	if (host && typeof host.wispFetch === 'function') {
		const origFetch = window.fetch.bind(window);
		window.fetch = (input, init) => {
			try {
				const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
				const parsed = new URL(raw, location.href);
				if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.origin !== location.origin) {
					return host.wispFetch(raw, init);
				}
			} catch {
				// Fall through to native fetch.
			}
			return origFetch(input, init);
		};
	}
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

	// VS Code discovers the built-in extensions under webEndpointUrlTemplate/extensions/
	// automatically; only pass vibeos-fs in additionalBuiltinExtensions to avoid 32 duplicate warnings.
	const additionalBuiltinExtensions = [URI.parse(APP_BASE + '/extensions/vibeos-fs')];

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
			'security.workspace.trust.startupPrompt': 'never',
			'security.workspace.trust.banner': 'never',
			'security.workspace.trust.emptyWindow': true,
			'workbench.startupEditor': 'none',
			'window.titleBarStyle': 'custom',
			'window.menuBarVisibility': 'classic',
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
				id: 'workbench.action.terminal.openNativeConsole',
				label: 'Terminal: Open New Terminal',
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

	create(document.body, workbenchOptions);
	installElectronTitlebar(host);
}

function installElectronTitlebar(host) {
	if (!host) return;
	let readyNotified = false;
	const notifyReady = () => {
		if (readyNotified) return;
		readyNotified = true;
		if (typeof host.onReady === 'function') {
			requestAnimationFrame(() => host.onReady());
		}
	};

	const interactiveTitlebarSelector = [
		'button',
		'a',
		'input',
		'select',
		'textarea',
		'.window-controls-container',
		'.menubar',
		'.menubar-menu-button',
		'.command-center',
		'.command-center-center',
		'.action-item',
		'.action-label',
		'.monaco-action-bar',
		'[role="button"]',
		'[role="menuitem"]',
		'[role="tab"]',
		'[role="combobox"]',
	].join(', ');

	const isDraggableTitlebarTarget = (target) => {
		if (!(target instanceof Element)) return false;
		return !target.closest(interactiveTitlebarSelector);
	};

	let maxBtn = null;
	const syncMaximizeIcon = () => {
		if (!maxBtn || typeof host.isMaximized !== 'function') return;
		const maximized = Boolean(host.isMaximized());
		maxBtn.classList.toggle('codicon-chrome-restore', maximized);
		maxBtn.classList.toggle('codicon-chrome-maximize', !maximized);
		const label = maximized ? 'Restore' : 'Maximize';
		maxBtn.title = label;
		maxBtn.setAttribute('aria-label', label);
	};

	const attachControls = () => {
		const workbenchEl = document.querySelector('.monaco-workbench');
		const titlebar = workbenchEl && workbenchEl.querySelector('.part.titlebar');
		if (!titlebar) return false;

		let controls = titlebar.querySelector('.titlebar-right .window-controls-container');
		if (!controls) {
			const right = titlebar.querySelector('.titlebar-right') || titlebar.querySelector('.titlebar-container') || titlebar;
			controls = document.createElement('div');
			controls.className = 'window-controls-container';
			right.appendChild(controls);
		}

		if (controls.dataset.vibeosControls !== 'true') {
			controls.dataset.vibeosControls = 'true';
			controls.replaceChildren();

			const makeButton = (className, label, onClick) => {
				const btn = document.createElement('button');
				btn.type = 'button';
				btn.className = 'window-icon ' + className;
				btn.title = label;
				btn.setAttribute('aria-label', label);
				btn.addEventListener('mousedown', (e) => e.stopPropagation());
				btn.addEventListener('click', (e) => {
					e.stopPropagation();
					onClick();
				});
				return btn;
			};

			const minBtn = makeButton('window-minimize codicon codicon-chrome-minimize', 'Minimize', () => {
				if (typeof host.minimize === 'function') host.minimize();
			});

			maxBtn = makeButton('window-max-restore codicon codicon-chrome-maximize', 'Maximize', () => {
				if (typeof host.toggleMaximize === 'function') {
					host.toggleMaximize();
					syncMaximizeIcon();
				}
			});
			syncMaximizeIcon();

			const closeBtn = makeButton('window-close codicon codicon-chrome-close', 'Close', () => {
				if (typeof host.close === 'function') host.close();
			});

			controls.append(minBtn, maxBtn, closeBtn);
		}

		if (titlebar.dataset.vibeosDrag !== 'true') {
			titlebar.dataset.vibeosDrag = 'true';
			titlebar.addEventListener('mousedown', (event) => {
				if (event.button !== 0) return;
				if (!isDraggableTitlebarTarget(event.target)) return;
				if (typeof host.startDrag === 'function') {
					host.startDrag(event.clientX, event.clientY);
				}
			});
			titlebar.addEventListener('dblclick', (event) => {
				if (!isDraggableTitlebarTarget(event.target)) return;
				if (typeof host.toggleMaximize === 'function') {
					host.toggleMaximize();
					syncMaximizeIcon();
				}
			});
		}

		notifyReady();
		return true;
	};

	if (attachControls()) return;

	const observer = new MutationObserver(() => {
		if (attachControls()) {
			// Keep observing lightly only until titlebar controls are mounted;
			// VS Code may re-render titlebar-right once on initial layout.
		}
	});
	observer.observe(document.body, { childList: true, subtree: true });

	window.addEventListener('resize', syncMaximizeIcon);
	window.setTimeout(notifyReady, 1500);
}

boot().catch((err) => {
	console.error('[vibeos-vscode] failed to boot VS Code Web Workbench:', err);
	const box = document.createElement('pre');
	box.style.cssText =
		'color:#f48771;background:#1e1e1e;padding:20px;margin:0;font:13px/1.5 monospace;white-space:pre-wrap;';
	box.textContent = 'Failed to start Visual Studio Code:\n' + (err && err.stack ? err.stack : String(err));
	document.body.appendChild(box);
	const host = getHostBridge();
	if (host && typeof host.onReady === 'function') {
		host.onReady();
	}
});
