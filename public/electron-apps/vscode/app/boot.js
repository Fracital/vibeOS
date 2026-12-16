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
(function () {
	if (typeof document === 'undefined' || window.__vibeosCtxMenuGuardInstalled) return;
	window.__vibeosCtxMenuGuardInstalled = true;
	const MENU_CLS = 'vbe-context-menu';
	const dismiss = () => {
		document.querySelectorAll('.' + MENU_CLS).forEach((n) => n.remove());
	};
	document.addEventListener('contextmenu', (ev) => {
		if (ev.defaultPrevented) return;
		ev.preventDefault();
		dismiss();
		const host = document.body || document.documentElement;
		if (!host) return;
		const el = ev.target && ev.target.nodeType === 1 ? ev.target : null;
		const editable = Boolean(el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable));
		const sel = (window.getSelection ? String(window.getSelection()) : '') || '';
		const menu = document.createElement('div');
		menu.className = MENU_CLS;
		menu.setAttribute('role', 'menu');
		menu.style.cssText = 'position:fixed;z-index:2147483647;min-width:148px;padding:4px;background:#252526;color:#cccccc;border:1px solid #454545;border-radius:5px;box-shadow:0 6px 18px rgba(0,0,0,0.35);font:12px/1.3 "Segoe UI",Tahoma,sans-serif;user-select:none;';
		for (const it of [
			{ label: 'Cut', disabled: !editable || !sel, cmd: 'cut' },
			{ label: 'Copy', disabled: !sel, cmd: 'copy' },
			{ label: 'Paste', disabled: !editable, cmd: 'paste' },
			{ sep: true },
			{ label: 'Select All', disabled: false, cmd: 'selectAll' },
		]) {
			if (it.sep) {
				const sep = document.createElement('div');
				sep.style.cssText = 'height:1px;margin:4px 6px;background:#454545;';
				menu.appendChild(sep);
				continue;
			}
			const btn = document.createElement('button');
			btn.type = 'button';
			btn.textContent = it.label;
			btn.disabled = Boolean(it.disabled);
			btn.style.cssText = 'display:block;width:100%;padding:5px 10px;border:0;border-radius:3px;background:transparent;text-align:left;font:inherit;cursor:default;color:' + (it.disabled ? '#6b6b6b' : '#cccccc') + ';';
			btn.addEventListener('click', (e) => {
				e.preventDefault();
				e.stopPropagation();
				dismiss();
				try { document.execCommand(it.cmd); } catch (_) {}
			});
			menu.appendChild(btn);
		}
		menu.style.left = Math.max(4, Math.min(Math.round(ev.clientX || 8), Math.max(4, (window.innerWidth || 1024) - 164))) + 'px';
		menu.style.top = Math.max(4, Math.min(Math.round(ev.clientY || 8), Math.max(4, (window.innerHeight || 640) - 160))) + 'px';
		host.appendChild(menu);
		const onDown = (e) => { if (!menu.contains(e.target)) { dismiss(); document.removeEventListener('pointerdown', onDown, true); } };
		const onKey = (e) => { if (e.key === 'Escape') { dismiss(); document.removeEventListener('keydown', onKey, true); } };
		document.addEventListener('pointerdown', onDown, true);
		document.addEventListener('keydown', onKey, true);
		window.addEventListener('blur', dismiss, { once: true });
	});
})();
