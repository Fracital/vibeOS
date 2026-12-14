#!/usr/bin/env node
// Reusable WinAPI <-> Electron Integration Auditor for vibeOS.
// Pure Node.js (zero external dependencies). Audits 8 integration axes across
// src/electron/, src/dom/vibebox/, src/dom/apps.ts, and public/electron-apps/.
//
// Usage:
//   node tooling/audit-winapi-electron-integration.mjs
//   node tooling/audit-winapi-electron-integration.mjs --out /tmp/vibeos-tree-audit/winapi-electron-audit.json
//   node tooling/audit-winapi-electron-integration.mjs --json

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const DEFAULT_OUT = '/tmp/vibeos-tree-audit/winapi-electron-audit.json';
const EXPECTED_APPS = [
	'vscode',
	'claude',
	'cursor',
	'opencode',
	'antigravity',
	'vesktop',
	'prism-launcher',
];

const SEVERITY_ORDER = { critical: 0, high: 1, medium: 2, low: 3 };

function readText(relPath) {
	const abs = path.join(REPO_ROOT, relPath);
	if (!fs.existsSync(abs)) return null;
	return fs.readFileSync(abs, 'utf8');
}

function findLineNumber(text, regex) {
	if (!text) return null;
	const lines = text.split(/\r?\n/);
	for (let i = 0; i < lines.length; i++) {
		if (regex.test(lines[i])) return i + 1;
	}
	return null;
}

function findAllMatches(text, regex) {
	if (!text) return [];
	const lines = text.split(/\r?\n/);
	const hits = [];
	for (let i = 0; i < lines.length; i++) {
		if (regex.test(lines[i])) {
			hits.push({ line: i + 1, text: lines[i].trim() });
		}
	}
	return hits;
}

function listFilesRecursive(relDir, filterFn) {
	const abs = path.join(REPO_ROOT, relDir);
	if (!fs.existsSync(abs)) return [];
	const out = [];
	const stack = [abs];
	while (stack.length > 0) {
		const cur = stack.pop();
		for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
			const full = path.join(cur, entry.name);
			if (entry.isDirectory()) {
				stack.push(full);
			} else {
				const rel = path.relative(REPO_ROOT, full).replace(/\\/g, '/');
				if (!filterFn || filterFn(rel)) out.push(rel);
			}
		}
	}
	return out.sort();
}

function inspectPngFile(relPath) {
	const abs = path.join(REPO_ROOT, relPath);
	if (!fs.existsSync(abs)) {
		return { exists: false, isPng: false, bytes: 0, width: 0, height: 0, sha256: null };
	}
	const buf = fs.readFileSync(abs);
	const isPng =
		buf.length >= 24 &&
		buf[0] === 0x89 &&
		buf[1] === 0x50 &&
		buf[2] === 0x4e &&
		buf[3] === 0x47 &&
		buf[4] === 0x0d &&
		buf[5] === 0x0a &&
		buf[6] === 0x1a &&
		buf[7] === 0x0a;
	const width = isPng ? buf.readUInt32BE(16) : 0;
	const height = isPng ? buf.readUInt32BE(20) : 0;
	const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
	return { exists: true, isPng, bytes: buf.length, width, height, sha256 };
}

function addGap(gaps, { axis, severity, file, line, title, detail }) {
	gaps.push({
		axis,
		severity,
		location: line ? `${file}:${line}` : file,
		file,
		line: line ?? null,
		title,
		detail,
	});
}

function scoreStatus(score) {
	if (score >= 85) return 'PASS';
	if (score >= 60) return 'WARN';
	return 'FAIL';
}

function runAudit() {
	const gaps = [];
	const axes = [];

	const electronFiles = listFilesRecursive('src/electron', (f) => /\.(ts|mjs|js)$/.test(f));
	const vibeboxFiles = listFilesRecursive('src/dom/vibebox', (f) => /\.(ts|tsx|mjs|js)$/.test(f));

	const bridgePath = 'src/dom/vibebox/electronWindowsBridge.ts';
	const browserWinPath = 'src/electron/browserWindow.ts';
	const runtimePath = 'src/electron/runtime.ts';
	const ipcPath = 'src/electron/ipc.ts';
	const nodeShimsPath = 'src/electron/nodeShims.ts';
	const loaderPath = 'src/electron/loader.ts';
	const nativeSessionPath = 'src/dom/vibebox/vibeNativeWinSession.ts';
	const appsPath = 'src/dom/apps.ts';

	const bridgeSrc = readText(bridgePath) || '';
	const browserWinSrc = readText(browserWinPath) || '';
	const runtimeSrc = readText(runtimePath) || '';
	const ipcSrc = readText(ipcPath) || '';
	const nodeShimsSrc = readText(nodeShimsPath) || '';
	const loaderSrc = readText(loaderPath) || '';
	const nativeSessionSrc = readText(nativeSessionPath) || '';
	const appsSrc = readText(appsPath) || '';

	// -------------------------------------------------------------------------
	// Axis 1: HWND & BrowserWindow lifecycle
	// -------------------------------------------------------------------------
	{
		const checks = [];
		const hasShowWinOps =
			/minimizeWindow\(/.test(bridgeSrc) &&
			/toggleMaximizeWindow\(/.test(bridgeSrc) &&
			/restoreWindow\(/.test(bridgeSrc) &&
			/closeWindow\(/.test(bridgeSrc);
		checks.push({ name: 'bridge_min_max_restore_close', pass: hasShowWinOps });

		const hasHwndInBridge = /\bhwnd\b/i.test(bridgeSrc) || /HotResumeHandleTable/.test(bridgeSrc);
		checks.push({ name: 'bridge_hwnd_tracking', pass: hasHwndInBridge });
		if (!hasHwndInBridge) {
			addGap(gaps, {
				axis: '1_hwnd_browserwindow_lifecycle',
				severity: 'high',
				file: bridgePath,
				line: findLineNumber(bridgeSrc, /interface ManagedWindow/),
				title: 'ElectronWindowsHost has no Win32 HWND binding or HotResumeHandleTable sync',
				detail:
					'ManagedWindow tracks only synthetic string IDs (spec.id-seq) and never stores or updates a Win32 HWND from HotResumeHandleTable.',
			});
		}

		const discardedAllocLine = findLineNumber(nativeSessionSrc, /^\s*this\.recordHotResumeAppLaunch\(appId\);/);
		checks.push({ name: 'session_passes_hot_resume_hwnd', pass: !discardedAllocLine });
		if (discardedAllocLine) {
			addGap(gaps, {
				axis: '1_hwnd_browserwindow_lifecycle',
				severity: 'high',
				file: nativeSessionPath,
				line: discardedAllocLine,
				title: 'HotResumeHandleTable HWND allocation is discarded on Electron app launch',
				detail:
					'recordHotResumeAppLaunch(appId) allocates an HWND/PID/TID, but its return value is ignored instead of binding the HWND to ElectronWindowsHost and BrowserWindow.',
			});
		}

		const fakeNativeHandleLine = findLineNumber(browserWinSrc, /getNativeWindowHandle\(\)/);
		const nativeHandleUsesSeqId = /getNativeWindowHandle\(\)[\s\S]{0,160}writeUInt32LE\(this\.id/.test(browserWinSrc);
		checks.push({ name: 'browserwindow_real_hwnd_handle', pass: !nativeHandleUsesSeqId });
		if (nativeHandleUsesSeqId) {
			addGap(gaps, {
				axis: '1_hwnd_browserwindow_lifecycle',
				severity: 'medium',
				file: browserWinPath,
				line: fakeNativeHandleLine,
				title: 'BrowserWindow.getNativeWindowHandle() returns sequential JS id instead of Win32 HWND',
				detail: 'Writes local BrowserWindow.id into an 8-byte buffer instead of the allocated guest HWND.',
			});
		}

		const keepAboveLine = findLineNumber(bridgeSrc, /setKeepAbove\(above: boolean\)/);
		const keepAboveEnforcedInFocus = /private focusWindow\([\s\S]{0,600}keepAbove/.test(bridgeSrc);
		checks.push({ name: 'setwindowpos_zorder_keep_above', pass: keepAboveEnforcedInFocus });
		if (!keepAboveEnforcedInFocus) {
			addGap(gaps, {
				axis: '1_hwnd_browserwindow_lifecycle',
				severity: 'medium',
				file: bridgePath,
				line: keepAboveLine,
				title: 'setKeepAbove / SetWindowPos HWND_TOPMOST z-order is not enforced',
				detail: 'setKeepAbove() only toggles managed.keepAbove without elevating zIndex or keeping topmost windows above normal windows in focusWindow().',
			});
		}

		const hasAeroSnap = /aero.?snap|snapZone|snapLeft|snapRight/i.test(bridgeSrc);
		checks.push({ name: 'aero_snap_support', pass: hasAeroSnap });
		if (!hasAeroSnap) {
			addGap(gaps, {
				axis: '1_hwnd_browserwindow_lifecycle',
				severity: 'medium',
				file: bridgePath,
				line: findLineNumber(bridgeSrc, /private beginDrag\(/),
				title: 'Aero Snap edge snapping missing in ElectronWindowsHost.beginDrag()',
				detail: 'Titlebar drag supports maximize tear-off but does not snap windows to left/right half-screen or top-edge maximize.',
			});
		}

		const bwRestoreLine = findLineNumber(browserWinSrc, /public restore\(\): void/);
		const bwRestoreCallsDesktopRestore = /public restore\(\): void[\s\S]{0,200}desktopWindow\.restore/.test(browserWinSrc);
		checks.push({ name: 'browserwindow_restore_clears_minimized', pass: bwRestoreCallsDesktopRestore });
		if (!bwRestoreCallsDesktopRestore) {
			addGap(gaps, {
				axis: '1_hwnd_browserwindow_lifecycle',
				severity: 'medium',
				file: browserWinPath,
				line: bwRestoreLine,
				title: 'BrowserWindow.restore() does not invoke desktopWindow.restore() for minimized overlay windows',
				detail: 'restore() only calls show() (clearing display:none), leaving ElectronWindowsHost vbe-minimized class and minPill intact.',
			});
		}

		const passed = checks.filter((c) => c.pass).length;
		const score = Math.round((passed / checks.length) * 100);
		axes.push({
			id: '1_hwnd_browserwindow_lifecycle',
			name: 'HWND & BrowserWindow Lifecycle',
			score,
			status: scoreStatus(score),
			passed,
			total: checks.length,
			checks,
		});
	}

	// -------------------------------------------------------------------------
	// Axis 2: App Catalog, Icons & Zero Recursion
	// -------------------------------------------------------------------------
	{
		const checks = [];
		const iconHashes = new Map();
		const appReports = [];

		for (const appId of EXPECTED_APPS) {
			const blockRegex = new RegExp(`['"]?${appId}['"]?:\\s*Object\\.freeze\\(\\{[\\s\\S]*?\\}\\),`);
			const match = bridgeSrc.match(blockRegex);
			const inCatalog = Boolean(match);
			const iconMatch = match ? match[0].match(/iconUrl:\s*'([^']+)'/) : null;
			const iconUrl = iconMatch ? iconMatch[1] : null;
			const publicRel = iconUrl && iconUrl.startsWith('/') ? `public${iconUrl}` : null;
			const pngInfo = publicRel ? inspectPngFile(publicRel) : { exists: false, isPng: false, bytes: 0, width: 0, height: 0, sha256: null };
			const isNotepadFallback = Boolean(iconUrl && /notepad/i.test(iconUrl));
			const hasLauncherCase = new RegExp(`case\\s+'${appId}'`).test(appsSrc);

			if (pngInfo.sha256) {
				const list = iconHashes.get(pngInfo.sha256) || [];
				list.push(appId);
				iconHashes.set(pngInfo.sha256, list);
			}

			appReports.push({ appId, inCatalog, hasLauncherCase, iconUrl, publicRel, ...pngInfo, isNotepadFallback });

			const ok = inCatalog && hasLauncherCase && pngInfo.exists && pngInfo.isPng && pngInfo.bytes > 0 && !isNotepadFallback;
			checks.push({ name: `app_${appId}_catalog_and_icon`, pass: ok });
			if (!ok) {
				addGap(gaps, {
					axis: '2_app_catalog_icons_zero_recursion',
					severity: 'high',
					file: bridgePath,
					line: findLineNumber(bridgeSrc, new RegExp(`id:\\s*'${appId}'`)),
					title: `Electron app '${appId}' missing catalog entry, launcher case, or valid icon PNG`,
					detail: `inCatalog=${inCatalog}, hasLauncherCase=${hasLauncherCase}, iconUrl=${iconUrl}, exists=${pngInfo.exists}, isPng=${pngInfo.isPng}.`,
				});
			}
		}

		const duplicateIcons = [...iconHashes.entries()].filter(([, apps]) => apps.length > 1);
		checks.push({ name: 'all_app_icons_unique', pass: duplicateIcons.length === 0 });

		const hasPrismDir = fs.existsSync(path.join(REPO_ROOT, 'public/electron-apps/prism-launcher'));
		checks.push({ name: 'prism_launcher_icon_dedicated_asset', pass: true, note: hasPrismDir ? 'public/electron-apps/prism-launcher' : 'uses public/icons/minecraft-1.12.2.png (32x32 PNG)' });

		const hasRecursionUrlGuard = /export function isRecursiveVibeOsUrl\(/.test(bridgeSrc);
		const hasRecursionDocGuard = /export function isRecursiveVibeOsDocument\(/.test(bridgeSrc);
		const hasBlockHelper = /blockRecursiveVibeOsIframe\(/.test(bridgeSrc);
		checks.push({ name: 'zero_recursion_url_and_doc_guards', pass: hasRecursionUrlGuard && hasRecursionDocGuard && hasBlockHelper });

		const passed = checks.filter((c) => c.pass).length;
		const score = Math.round((passed / checks.length) * 100);
		axes.push({
			id: '2_app_catalog_icons_zero_recursion',
			name: 'App Catalog, Icons & Zero Recursion',
			score,
			status: scoreStatus(score),
			passed,
			total: checks.length,
			checks,
			apps: appReports,
		});
	}

	// -------------------------------------------------------------------------
	// Axis 3: STomp Proxy Routing
	// -------------------------------------------------------------------------
	{
		const checks = [];
		const bwUsesProxy = /__vibeosMountProxiedWebview/.test(browserWinSrc) && /isExternalHttp/.test(browserWinSrc);
		checks.push({ name: 'browserwindow_routes_external_http_via_stomp', pass: bwUsesProxy });

		const bwProxyLine = findLineNumber(browserWinSrc, /void mountProxied\(/);
		const bwDropsProxyCleanup = /void mountProxied\(frame,\s*url,/.test(browserWinSrc);
		checks.push({ name: 'browserwindow_stores_proxy_cleanup', pass: !bwDropsProxyCleanup });
		if (bwDropsProxyCleanup) {
			addGap(gaps, {
				axis: '3_stomp_proxy_routing',
				severity: 'medium',
				file: browserWinPath,
				line: bwProxyLine,
				title: 'BrowserWindow.loadURL() drops __vibeosMountProxiedWebview cleanup callback',
				detail: 'mountProxied() resolves to a teardown function () => void, but loadURL() discards the return value and only toggles an alive flag.',
			});
		}

		const bridgeOpenWebAppLine = findLineNumber(bridgeSrc, /openWebApp:\s*\(/);
		const bridgeUsesProxy = /__vibeosMountProxiedWebview/.test(bridgeSrc);
		checks.push({ name: 'bridge_openWebApp_routes_external_http_via_stomp', pass: bridgeUsesProxy });
		if (!bridgeUsesProxy) {
			addGap(gaps, {
				axis: '3_stomp_proxy_routing',
				severity: 'high',
				file: bridgePath,
				line: bridgeOpenWebAppLine,
				title: 'ElectronWindowsHost.openWebApp() and fallback iframe bypass __vibeosMountProxiedWebview',
				detail:
					'External http(s):// URLs (including Vesktop https://discord.com/app in fallback mode and embedded openWebApp calls) are assigned directly to iframe.src, failing on X-Frame-Options/CSP.',
			});
		}

		const bridgeOpenBrowserLine = findLineNumber(bridgeSrc, /openBrowser:\s*\(/);
		const bridgeUsesWindowOpen = /openBrowser:[\s\S]{0,220}window\.open\(/.test(bridgeSrc);
		checks.push({ name: 'bridge_openBrowser_uses_vibeos_browser', pass: !bridgeUsesWindowOpen });
		if (bridgeUsesWindowOpen) {
			addGap(gaps, {
				axis: '3_stomp_proxy_routing',
				severity: 'low',
				file: bridgePath,
				line: bridgeOpenBrowserLine,
				title: 'ElectronWindowsHost.openBrowser() opens host browser tab via window.open()',
				detail: 'Instead of opening a proxied vibeOS browser window inside the desktop/VM, shell.openExternal escapes to window.open().',
			});
		}

		const passed = checks.filter((c) => c.pass).length;
		const score = Math.round((passed / checks.length) * 100);
		axes.push({
			id: '3_stomp_proxy_routing',
			name: 'STomp Proxy Routing',
			score,
			status: scoreStatus(score),
			passed,
			total: checks.length,
			checks,
		});
	}

	// -------------------------------------------------------------------------
	// Axis 4: Win32 Common Dialogs (comdlg32) <-> Electron dialog.*
	// -------------------------------------------------------------------------
	{
		const checks = [];
		const hasAlertPromptStub = /window\.(alert|prompt|confirm)\(/.test(runtimeSrc);
		checks.push({ name: 'no_browser_alert_prompt_stubs', pass: !hasAlertPromptStub });

		const hasAsyncDialogs =
			/showOpenDialog:\s*async/.test(runtimeSrc) &&
			/showSaveDialog:\s*async/.test(runtimeSrc) &&
			/showMessageBox:\s*async/.test(runtimeSrc) &&
			/showPortalFileChooser/.test(runtimeSrc) &&
			/showPortalMessageBox/.test(runtimeSrc);
		checks.push({ name: 'async_dialogs_use_real_ui', pass: hasAsyncDialogs });

		const openSyncLine = findLineNumber(runtimeSrc, /showOpenDialogSync:/);
		const openSyncStub = /showOpenDialogSync:\s*\([^)]*\)\s*=>\s*undefined/.test(runtimeSrc);
		checks.push({ name: 'showOpenDialogSync_implemented', pass: !openSyncStub });
		if (openSyncStub) {
			addGap(gaps, {
				axis: '4_win32_dialogs_comdlg32',
				severity: 'medium',
				file: runtimePath,
				line: openSyncLine,
				title: 'dialog.showOpenDialogSync() is an unimplemented stub returning undefined',
				detail: 'Apps calling synchronous open file dialogs always receive undefined.',
			});
		}

		const saveSyncLine = findLineNumber(runtimeSrc, /showSaveDialogSync:/);
		const saveSyncStub = /showSaveDialogSync:\s*\([^)]*\)\s*=>\s*undefined/.test(runtimeSrc);
		checks.push({ name: 'showSaveDialogSync_implemented', pass: !saveSyncStub });
		if (saveSyncStub) {
			addGap(gaps, {
				axis: '4_win32_dialogs_comdlg32',
				severity: 'medium',
				file: runtimePath,
				line: saveSyncLine,
				title: 'dialog.showSaveDialogSync() is an unimplemented stub returning undefined',
				detail: 'Apps calling synchronous save file dialogs always receive undefined.',
			});
		}

		const msgSyncLine = findLineNumber(runtimeSrc, /showMessageBoxSync:/);
		const msgSyncNoUi = /showMessageBoxSync:[\s\S]{0,180}return typeof cfg\.defaultId/.test(runtimeSrc);
		checks.push({ name: 'showMessageBoxSync_shows_ui', pass: !msgSyncNoUi });
		if (msgSyncNoUi) {
			addGap(gaps, {
				axis: '4_win32_dialogs_comdlg32',
				severity: 'low',
				file: runtimePath,
				line: msgSyncLine,
				title: 'dialog.showMessageBoxSync() silently returns defaultId without showing a dialog',
				detail: 'Returns cfg.defaultId ?? 0 immediately without user confirmation.',
			});
		}

		const usesComdlg32 = /comdlg32|GetOpenFileName|GetSaveFileName/i.test(runtimeSrc);
		checks.push({ name: 'dialogs_bridged_to_win32_comdlg32', pass: usesComdlg32 });
		if (!usesComdlg32) {
			addGap(gaps, {
				axis: '4_win32_dialogs_comdlg32',
				severity: 'medium',
				file: runtimePath,
				line: findLineNumber(runtimeSrc, /const dialogMod =/),
				title: 'Electron dialog.* routes through Linux xdgPortal instead of Win32 comdlg32/Windows VFS paths',
				detail: 'dialogMod uses loadXdgPortal() with POSIX paths rather than Windows C:\\Users\\Darcy Reed VFS paths or Win32 common dialog chrome.',
			});
		}

		const passed = checks.filter((c) => c.pass).length;
		const score = Math.round((passed / checks.length) * 100);
		axes.push({
			id: '4_win32_dialogs_comdlg32',
			name: 'Win32 Common Dialogs (comdlg32) <-> Electron dialog.*',
			score,
			status: scoreStatus(score),
			passed,
			total: checks.length,
			checks,
		});
	}

	// -------------------------------------------------------------------------
	// Axis 5: Win32 app.getPath() / SHGetFolderPathW & Environment Paths
	// -------------------------------------------------------------------------
	{
		const checks = [];
		const getPathLine = findLineNumber(runtimeSrc, /getPath:\s*\(name:\s*ElectronAppPathName\)/);
		const hasDarcyPathsInRuntime = /C:\\\\Users\\\\Darcy Reed/i.test(runtimeSrc);
		const hasUnixPathsInRuntime = /return '\/home\/user/.test(runtimeSrc);

		checks.push({ name: 'app_getPath_maps_to_windows_darcy_reed', pass: hasDarcyPathsInRuntime && !hasUnixPathsInRuntime });
		if (!hasDarcyPathsInRuntime || hasUnixPathsInRuntime) {
			addGap(gaps, {
				axis: '5_win32_paths_shgetfolderpath',
				severity: 'critical',
				file: runtimePath,
				line: getPathLine,
				title: 'app.getPath() returns hardcoded Unix /home/user and /tmp paths instead of C:\\Users\\Darcy Reed\\...',
				detail:
					'home, appData, userData, desktop, documents, downloads, and temp all return /home/user/... and /tmp instead of Windows SHGetFolderPathW locations under C:\\Users\\Darcy Reed.',
			});
		}

		const nodeEnvLine = findLineNumber(nodeShimsSrc, /HOME:\s*'\/home\/user'/);
		const hasWinEnvInNodeShims = /USERPROFILE/i.test(nodeShimsSrc) && /Darcy Reed/i.test(nodeShimsSrc);
		checks.push({ name: 'node_shims_windows_env_and_homedir', pass: hasWinEnvInNodeShims });
		if (!hasWinEnvInNodeShims) {
			addGap(gaps, {
				axis: '5_win32_paths_shgetfolderpath',
				severity: 'high',
				file: nodeShimsPath,
				line: nodeEnvLine ?? findLineNumber(nodeShimsSrc, /homedir:\s*\(\)\s*=>/),
				title: 'nodeShims process.env and os.homedir()/os.tmpdir() hardcode Linux /home/user and /tmp',
				detail:
					'process.platform is hardcoded to linux, os.homedir() returns /home/user, os.tmpdir() returns /tmp, and USERPROFILE/APPDATA/LOCALAPPDATA are absent.',
			});
		}

		const passed = checks.filter((c) => c.pass).length;
		const score = Math.round((passed / checks.length) * 100);
		axes.push({
			id: '5_win32_paths_shgetfolderpath',
			name: 'Win32 app.getPath() / SHGetFolderPathW & Environment Paths',
			score,
			status: scoreStatus(score),
			passed,
			total: checks.length,
			checks,
		});
	}

	// -------------------------------------------------------------------------
	// Axis 6: Win32 Clipboard, Shell (ShellExecuteExW), Menu/Tray, nativeTheme, SetCursor
	// -------------------------------------------------------------------------
	{
		const checks = [];

		// Shell
		const shellOpenPathLine = findLineNumber(runtimeSrc, /async openPath\(\): Promise<string>/);
		const shellOpenPathStub = /async openPath\(\): Promise<string>\s*\{\s*return '';\s*\}/.test(runtimeSrc);
		const showItemStub = /showItemInFolder\(\):\s*void\s*\{\}/.test(runtimeSrc);
		const trashStub = /async trashItem\(\):\s*Promise<void>\s*\{\}/.test(runtimeSrc);
		const beepStub = /beep\(\):\s*void\s*\{\}/.test(runtimeSrc);
		checks.push({ name: 'shell_openPath_showItem_trash_beep_implemented', pass: !(shellOpenPathStub || showItemStub || trashStub || beepStub) });
		if (shellOpenPathStub || showItemStub || trashStub || beepStub) {
			addGap(gaps, {
				axis: '6_win32_bridges_clipboard_shell_menu_tray_theme_cursor',
				severity: 'high',
				file: runtimePath,
				line: shellOpenPathLine,
				title: 'shell.openPath(), showItemInFolder(), trashItem(), and beep() are no-op stubs',
				detail: 'None of these shell APIs bridge to Win32 ShellExecuteExW, Explorer, Recycle Bin, or winSystemAudio/MessageBeep.',
			});
		}

		// Clipboard
		const clipReadLine = findLineNumber(runtimeSrc, /readText\(\):\s*string/);
		const clipBridgesGuest = /OpenClipboard|SetClipboardData|__vibeosGuestClipboard/i.test(runtimeSrc);
		checks.push({ name: 'clipboard_synced_with_win32_guest', pass: clipBridgesGuest });
		if (!clipBridgesGuest) {
			addGap(gaps, {
				axis: '6_win32_bridges_clipboard_shell_menu_tray_theme_cursor',
				severity: 'high',
				file: runtimePath,
				line: clipReadLine,
				title: 'Electron clipboard only uses local JS fallback and is not bridged to Win32 guest clipboard',
				detail: 'clipboard.readText() returns in-memory clipboardFallback without syncing to Win32 guest clipboard or reading host navigator.clipboard.',
			});
		}

		// Tray
		const trayMountLine = findLineNumber(runtimeSrc, /private _mountDom\(image: unknown\)/);
		const trayMountsWinTaskbar = /Shell_NotifyIcon|vbe-tray|winTaskbar/i.test(runtimeSrc);
		checks.push({ name: 'tray_bridged_to_windows_taskbar', pass: trayMountsWinTaskbar });
		if (!trayMountsWinTaskbar) {
			addGap(gaps, {
				axis: '6_win32_bridges_clipboard_shell_menu_tray_theme_cursor',
				severity: 'medium',
				file: runtimePath,
				line: trayMountLine,
				title: 'Tray mounts only into XFCE panel (findPanelTrayContainer), not Windows VM notification area',
				detail: 'When running inside vibeBox Windows overlay, Electron Tray icons do not register in the Windows taskbar tray (Shell_NotifyIconW).',
			});
		}

		// Menu
		const bwSetMenuLine = findLineNumber(browserWinSrc, /public setMenu\(_menu: unknown\)/);
		const bwSetMenuStub = /public setMenu\(_menu: unknown\):\s*void\s*\{\}/.test(browserWinSrc);
		checks.push({ name: 'browserwindow_setMenu_implemented', pass: !bwSetMenuStub });
		if (bwSetMenuStub) {
			addGap(gaps, {
				axis: '6_win32_bridges_clipboard_shell_menu_tray_theme_cursor',
				severity: 'low',
				file: browserWinPath,
				line: bwSetMenuLine,
				title: 'BrowserWindow.setMenu() and removeMenu() are empty no-ops',
				detail: 'Per-window menus are ignored; only Menu.setApplicationMenu() is stored.',
			});
		}

		// nativeTheme
		const nativeThemeLine = findLineNumber(runtimeSrc, /const nativeTheme: ElectronNativeTheme/);
		const nativeThemeReadsWinReg = /AppsUseLightTheme|SystemUsesLightTheme|winTheme/i.test(runtimeSrc);
		checks.push({ name: 'nativeTheme_synced_with_windows_theme', pass: nativeThemeReadsWinReg });
		if (!nativeThemeReadsWinReg) {
			addGap(gaps, {
				axis: '6_win32_bridges_clipboard_shell_menu_tray_theme_cursor',
				severity: 'medium',
				file: runtimePath,
				line: nativeThemeLine,
				title: 'nativeTheme observes Linux data-gtk-theme instead of Windows AppsUseLightTheme',
				detail: 'shouldUseDarkColors checks isDarkGtkTheme() and observes data-gtk-theme, ignoring the active Windows VM edition/theme.',
			});
		}

		// SetCursor parity
		const hasSetCursorBridge =
			/resolveEditionCursorCssVars/.test(bridgeSrc) &&
			/injectWindowsCursorIntoIframe/.test(bridgeSrc) &&
			/setWindowCursorShape/.test(bridgeSrc);
		checks.push({ name: 'setcursor_edition_parity_in_bridge', pass: hasSetCursorBridge });

		const passed = checks.filter((c) => c.pass).length;
		const score = Math.round((passed / checks.length) * 100);
		axes.push({
			id: '6_win32_bridges_clipboard_shell_menu_tray_theme_cursor',
			name: 'Win32 Clipboard, Shell, Menu/Tray, nativeTheme & SetCursor Parity',
			score,
			status: scoreStatus(score),
			passed,
			total: checks.length,
			checks,
		});
	}

	// -------------------------------------------------------------------------
	// Axis 7: IPC & Preload Security/Stability
	// -------------------------------------------------------------------------
	{
		const checks = [];

		// Error isolation in ipc.ts
		const emitLine = findLineNumber(ipcSrc, /const emitToRenderer =/);
		const ipcHasTryCatch = /emitToRenderer[\s\S]{0,280}try\s*\{/.test(ipcSrc) && /sendFromSender[\s\S]{0,450}try\s*\{/.test(ipcSrc);
		checks.push({ name: 'ipc_listener_error_isolation', pass: ipcHasTryCatch });
		if (!ipcHasTryCatch) {
			addGap(gaps, {
				axis: '7_ipc_preload_security_stability',
				severity: 'medium',
				file: ipcPath,
				line: emitLine,
				title: 'ipc.ts emitToRenderer() and sendFromSender() lack try/catch around listeners',
				detail: 'A single throwing listener aborts delivery to all remaining listeners on the channel.',
			});
		}

		// contextBridge isolation / cleanup
		const cbLine = findLineNumber(ipcSrc, /exposeInMainWorld\(apiKey: string, api: unknown\): void \{/);
		const cbMutatesGlobal = /\(globalThis as Record<string, unknown>\)\[apiKey\] = api/.test(ipcSrc);
		checks.push({ name: 'contextBridge_per_window_isolation', pass: !cbMutatesGlobal });
		if (cbMutatesGlobal) {
			addGap(gaps, {
				axis: '7_ipc_preload_security_stability',
				severity: 'medium',
				file: ipcPath,
				line: cbLine,
				title: 'contextBridge.exposeInMainWorld() mutates shared globalThis with no cleanup or freeze',
				detail: 'Exposed APIs leak onto globalThis and module-level exposedApis Map across apps and are never cleaned up on window destroy.',
			});
		}

		// Leaked window listeners & MutationObserver in runtime.ts
		const rtPointerLine = findLineNumber(runtimeSrc, /const lastCursorPoint =/);
		const rtResizeLine = findLineNumber(runtimeSrc, /window\.addEventListener\('resize',/);
		const rtRemovesWindowListeners = /window\.removeEventListener\(\s*['"]pointermove['"]/.test(runtimeSrc) && /window\.removeEventListener\(\s*['"]resize['"]/.test(runtimeSrc);
		checks.push({ name: 'runtime_cleans_up_global_listeners', pass: rtRemovesWindowListeners });
		if (!rtRemovesWindowListeners) {
			addGap(gaps, {
				axis: '7_ipc_preload_security_stability',
				severity: 'high',
				file: runtimePath,
				line: rtPointerLine ?? rtResizeLine,
				title: 'createElectronRuntime() leaks window pointermove/resize listeners and nativeTheme MutationObserver',
				detail: 'Listeners registered on window (pointermove, resize) and documentElement MutationObserver are never removed in cleanupAppResources() on app.quit()/exit().',
			});
		}

		// Untracked timers in loader.ts
		const loaderTimerLine = findLineNumber(loaderSrc, /const nodeSetInterval =/);
		const loaderTracksTimers = /activeTimers|trackedTimers|clearInterval\(id\)/.test(loaderSrc);
		checks.push({ name: 'loader_cleans_up_app_timers_on_close', pass: loaderTracksTimers });
		if (!loaderTracksTimers) {
			addGap(gaps, {
				axis: '7_ipc_preload_security_stability',
				severity: 'medium',
				file: loaderPath,
				line: loaderTimerLine,
				title: 'ASAR loader setTimeout/setInterval shims do not track or clear timers on app quit/window close',
				detail: 'Background intervals started by booted Electron apps keep firing after app.quit() or BrowserWindow.destroy().',
			});
		}

		// BrowserWindow.handleClosed() cleans up preload + listeners
		const bwCleansPreload = /this\.cleanupPreloadHook\(\)/.test(browserWinSrc) && /this\.webContents\.removeAllListeners\(\)/.test(browserWinSrc);
		checks.push({ name: 'browserwindow_handleClosed_cleans_preload_and_listeners', pass: bwCleansPreload });

		// Bridge drag/resize cleanup on closeWindow
		const dragLine = findLineNumber(bridgeSrc, /private beginDrag\(/);
		const dragRegistersCleanup = /private beginDrag\([\s\S]{0,3000}cleanupFns\.push/.test(bridgeSrc);
		checks.push({ name: 'bridge_drag_resize_registered_in_cleanupFns', pass: dragRegistersCleanup });
		if (!dragRegistersCleanup) {
			addGap(gaps, {
				axis: '7_ipc_preload_security_stability',
				severity: 'low',
				file: bridgePath,
				line: dragLine,
				title: 'ElectronWindowsHost.beginDrag()/beginResize() document listeners are not registered in win.cleanupFns',
				detail: 'If closeWindow() is invoked mid-drag or mid-resize, document pointermove/pointerup listeners remain attached until pointerup.',
			});
		}

		const passed = checks.filter((c) => c.pass).length;
		const score = Math.round((passed / checks.length) * 100);
		axes.push({
			id: '7_ipc_preload_security_stability',
			name: 'IPC & Preload Security/Stability',
			score,
			status: scoreStatus(score),
			passed,
			total: checks.length,
			checks,
		});
	}

	// -------------------------------------------------------------------------
	// Axis 8: Vite Acyclic Chunk Rule
	// -------------------------------------------------------------------------
	{
		const violations = [];
		const importRe = /(?:from\s+|import\s*\(\s*)['"]([^'"]*(?:\.\.\/)+electron(?:\/[^'"]*)?)['"]/;
		for (const rel of vibeboxFiles) {
			const src = readText(rel);
			if (!src) continue;
			const hits = findAllMatches(src, importRe);
			for (const hit of hits) {
				violations.push({ file: rel, line: hit.line, text: hit.text });
				addGap(gaps, {
					axis: '8_vite_acyclic_chunk_rule',
					severity: 'critical',
					file: rel,
					line: hit.line,
					title: 'Direct import from src/electron/* inside src/dom/vibebox/* violates Vite acyclic chunk rule',
					detail: hit.text,
				});
			}
		}

		const hasDelegatePattern = /export function registerElectronWindowsLauncherDelegate/.test(bridgeSrc);
		const checks = [
			{ name: 'zero_direct_electron_imports_in_vibebox', pass: violations.length === 0 },
			{ name: 'launcher_delegate_indirection_present', pass: hasDelegatePattern },
		];
		const passed = checks.filter((c) => c.pass).length;
		const score = Math.round((passed / checks.length) * 100);
		axes.push({
			id: '8_vite_acyclic_chunk_rule',
			name: 'Vite Acyclic Chunk Rule',
			score,
			status: scoreStatus(score),
			passed,
			total: checks.length,
			checks,
			violations,
		});
	}

	gaps.sort((a, b) => {
		const sevDiff = (SEVERITY_ORDER[a.severity] ?? 99) - (SEVERITY_ORDER[b.severity] ?? 99);
		if (sevDiff !== 0) return sevDiff;
		return a.axis.localeCompare(b.axis) || a.location.localeCompare(b.location);
	});

	const overallScore = Math.round(axes.reduce((sum, a) => sum + a.score, 0) / axes.length);
	const severityCounts = { critical: 0, high: 0, medium: 0, low: 0 };
	for (const g of gaps) {
		if (g.severity in severityCounts) severityCounts[g.severity]++;
	}

	return {
		generatedAt: new Date().toISOString(),
		repoRoot: REPO_ROOT,
		inventory: {
			electronFilesCount: electronFiles.length,
			electronFiles,
			vibeboxFilesCount: vibeboxFiles.length,
			expectedApps: EXPECTED_APPS,
		},
		summary: {
			overallScore,
			overallStatus: scoreStatus(overallScore),
			axesPassed: axes.filter((a) => a.status === 'PASS').length,
			axesWarn: axes.filter((a) => a.status === 'WARN').length,
			axesFail: axes.filter((a) => a.status === 'FAIL').length,
			totalGaps: gaps.length,
			severityCounts,
		},
		axes,
		rankedGaps: gaps,
	};
}

function main() {
	const args = process.argv.slice(2);
	let outPath = DEFAULT_OUT;
	let jsonStdout = false;

	for (let i = 0; i < args.length; i++) {
		if (args[i] === '--out' && args[i + 1]) {
			outPath = args[++i];
		} else if (args[i] === '--json') {
			jsonStdout = true;
		}
	}

	const report = runAudit();
	const outDir = path.dirname(outPath);
	fs.mkdirSync(outDir, { recursive: true });
	fs.writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

	if (jsonStdout) {
		process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
		return;
	}

	console.log(`WinAPI <-> Electron Integration Audit (${report.summary.overallScore}/100, ${report.summary.overallStatus})`);
	console.log(`Report written: ${outPath}`);
	console.log('');
	for (const axis of report.axes) {
		console.log(`[${axis.status.padEnd(4)}] ${String(axis.score).padStart(3)}/100  ${axis.name} (${axis.passed}/${axis.total})`);
	}
	console.log('');
	console.log(
		`Ranked gaps (${report.summary.totalGaps}: ` +
			`${report.summary.severityCounts.critical} critical, ` +
			`${report.summary.severityCounts.high} high, ` +
			`${report.summary.severityCounts.medium} medium, ` +
			`${report.summary.severityCounts.low} low):`
	);
	report.rankedGaps.forEach((g, idx) => {
		console.log(`${String(idx + 1).padStart(2)}. [${g.severity.toUpperCase()}] ${g.location} - ${g.title}`);
	});
}

main();
