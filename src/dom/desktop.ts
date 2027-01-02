import { nativeKernelFeaturesWanted } from './nativeKernelFeatures';
import { DEFAULT_WALLPAPER_REL, wallpaperUrl } from './builtinWallpapers.mjs';
import { nativePortSelected } from '../vgtk/platform/nativeDefaults';
import { resolveWindowApplication, type WindowApplicationIdentity } from './windowIdentity';
import { openAppManager, registerApplications } from './apps';
import { applicationEntries, entryIcon, installApplicationRegistry, menuAppEntries, onApplicationsChanged, openVibeosApp, registerProgram, runCommand, setIconImage, vibeosAppsApi, windowDesktopId } from './appRegistry';
import { browserErrorPage, launchBrowser, mountProxiedWebview, setBrowserHost } from './browser';
import { launchEmulator, setEmulatorHost } from './emulator';
import { setPythonGuiHost } from './pythonGuiHost';
import { setQemuCliDesktopApi } from './vibebox/qemuCli';
import { activeVmSessions } from './vibebox/session';
import { getMountedVmDisk } from './vmDiskMount';
import { createMountedDiskSource, type ExplorerFsSource } from '../nt/explorer/explorerFsBridge';
import { computeDesktopResizeBounds } from './vibebox/windowSizing';
import { openMouseSettings, applyMouseSettings, readMouseSettings } from './mouse';
import { initCursorTheme } from './cursorTheme';
import { installPointerLockCursor } from './pointerLockCursor';
import { cachedSiteInfo, inspectSite, installSite } from './catalog';
import { bootWelcome, openWelcome } from './welcome';
import { createDocklikeTaskbar } from './docklike';
import {createXfceLayoutController} from './xfceLayout';
import {createDesktopContextMenu} from './desktopContextMenu';
import {createPanelContextMenu, createPanelPopup} from './panelContextMenu';
import {createWindowContextMenu, type WindowContextMenu} from './windowContextMenu';
import {easyResizeEdge, startMoveResize, type ResizeEdge} from './windowMoveResize';
import {installEasyClickModifier, pagePoint, setXfwmFrameKeys, watchXfwmFrameInput, type PointerPoint} from './xfwmFrameInput';
import {mountDesktopIcons} from './desktopIcons';
import {openLauncherEditorDialog} from './xfceLauncherDialog';
import {openXfceIconChooser} from './xfceIconChooser';
import {mountDesktopSpotlight} from './desktopSpotlight';
import {openFileManager} from './fileManager';
import {openShellTerminal} from './terminal';
import {createPanelPlugins, legacyPluginId, panelPluginInfo, panelWindowFor, pluginFor, pluginType} from './panelPlugins';
import type {PanelManager} from './panelPlugins';
import {createPanelDialogs} from './panelDialogs';
import {createWorkspaces, deleteWorkspace, getWorkspaces, insertWorkspace, moveInLayout, switchWorkspace} from './workspaces';
import {createSessionController} from './sessionActions';
import {installWmHost} from './wmHost';
import {keyboardGrabOwner} from './xfwmKeyboardGrab';
import {constrainClientAxis,copyGeometryHints,type ClientGeometryHints} from './xfwmGeometry';
import {attachClientPaint,type ClientPaintHost} from './xfwmClientPaint';
import {readPanelWindow} from './xfceLayout';
import type {PanelInsets} from './xfceLayout';
import {guestClipboardGet, guestClipboardPaste} from './guestClipboard';
import {installClipboardPage} from './clipboardPage';
import {openXfceSettings} from './xfceSettings';
import {getKernel} from './kernel';
import {xfconf, normalizeShortcut} from './xfconf';
import {createXfwmEngine} from './xfwmTheme';
import {computeRestoreDragOrigin, createXfwmCycle, easyClickHeld, installXfwmEffects, installXfwmZoom, isDragButtonReleased, isWindowInteractivelyMovingOrResizing, lastUserInput, resolveDragEventPoint, trackXfwmInput, xfwmMoveTile, xfwmOption, xfwmPlace, xfwmPlaceFrozen, frozenPlacementEnabled, xfwmSnap, xfwmTileRect} from './xfwmBehavior';
import {installPortalFileInputHooks, registerPortalDesktopApi, registerPortalGuestFs} from '../vgtk/platform/xdgPortal';
import * as portalGuestFs from './fsPromises';
import type {Rect, TileMode} from './xfwmBehavior';
import {xfwmActionFor} from './xfwmShortcuts';
import {commandShortcutFor, isDefaultCommandChord} from './xfceCommandShortcuts';
import {installFullscreenMode} from './xfwmFullscreen';
import type {XfwmAction} from './xfwmShortcuts';
import type {XfwmEngine} from './xfwmTheme';
import {installXsettings} from './gtkTheme';
import {installGtkWm} from './gtkWm';
import type {GtkWmShellSurfaceInfo} from './gtkWm';
import {nativeEnabled} from './variant';
import type { DocklikeTaskbar, DockWindowHandle } from './docklike';
import type { AppEntry, BrowserHost, DesktopAPI, DesktopWindow, NativeShellWindow, WindowSpec } from './types';
import { assetUrl, iconUrl, setAssetPages, setAssetResolver } from './types';
import './desktop.css';
import './apps.css';
import './browser.css';
import './emulator.css';
import './mouse.css';
import './xfceLayout.css';

// The workarea left by the struts of every panel (panelWorkarea() in xfceLayout.ts).
let workarea: PanelInsets = {top: 26, right: 0, bottom: 0, left: 0};
const measureTopPanelInset = (): number => {
	const vh = window.innerHeight;
	if(!Number.isFinite(vh) || vh <= 0)return 0;
	const maxInset = Math.floor(vh * 0.35);
	let inset = 0;
	const selector = '.vo-panel[data-edge="top"], .vo-panel-top, [data-wm-kind="dock"] > *, [data-wm-kind="dock"] [data-vgtk-shell-painted="panel"], .xfce4-panel[data-vgtk-shell-painted]';
	for(const el of document.querySelectorAll<HTMLElement>(selector)){
		if(el.hidden || el.getAttribute('aria-hidden') === 'true')continue;
		const cs = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null;
		if(cs && (cs.display === 'none' || cs.visibility === 'hidden'))continue;
		const rect = el.getBoundingClientRect();
		const layoutW = el.offsetWidth || rect.width;
		const layoutH = el.offsetHeight || rect.height;
		if(layoutW <= 0 || layoutH <= 0 || layoutW < layoutH)continue;
		if(rect.top <= 12 && rect.bottom <= vh * 0.5 && layoutH <= maxInset){
			const fromRect = rect.bottom > 0 ? rect.bottom : 0;
			inset = Math.max(inset, Math.min(maxInset, Math.ceil(Math.max(fromRect, layoutH))));
		}
	}
	return inset;
};
const measureBottomDockInset = (): number => {
	const vh = window.innerHeight;
	if(!Number.isFinite(vh) || vh <= 0)return 0;
	const maxInset = Math.floor(vh * 0.35);
	let inset = 0;
	const selector = '.docklike-bar, .vo-panel[data-edge="bottom"], .vo-panel-bottom, [data-wm-kind="dock"] > *, [data-wm-kind="dock"] [data-vgtk-shell-painted="panel"], .xfce4-panel[data-vgtk-shell-painted]';
	for(const el of document.querySelectorAll<HTMLElement>(selector)){
		if(el.hidden || el.getAttribute('aria-hidden') === 'true')continue;
		const cs = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null;
		if(cs && (cs.display === 'none' || cs.visibility === 'hidden'))continue;
		const rect = el.getBoundingClientRect();
		const layoutW = el.offsetWidth || rect.width;
		const layoutH = el.offsetHeight || rect.height;
		if(layoutW <= 0 || layoutH <= 0 || layoutW < layoutH)continue;
		// Include bottom-edge docks even while intelligent autohide slides them below vh,
		// so maximized windows always stop cleanly above the dock.
		if(rect.top >= vh * 0.5 && rect.bottom >= vh - 12 && layoutH <= maxInset){
			const fromRect = rect.top < vh ? vh - rect.top : 0;
			inset = Math.max(inset, Math.min(maxInset, Math.ceil(Math.max(fromRect, layoutH))));
		}
	}
	return inset;
};
const effectiveWorkarea = (): PanelInsets => ({
	top: Math.max(workarea.top, measureTopPanelInset()),
	right: workarea.right,
	bottom: Math.max(workarea.bottom, measureBottomDockInset()),
	left: workarea.left,
});
const workareaRectFrom = (area: PanelInsets, vw: number, vh: number): Rect => ({
	x: area.left,
	y: area.top,
	width: Math.max(0, vw - area.left - area.right),
	height: Math.max(0, vh - area.top - area.bottom),
});
const fillWorkarea = (element: HTMLElement): void => {
	const area = effectiveWorkarea();
	element.style.left = area.left + 'px';
	element.style.top = area.top + 'px';
	element.style.width = Math.max(0, window.innerWidth - area.left - area.right) + 'px';
	element.style.height = Math.max(0, window.innerHeight - area.top - area.bottom) + 'px';
};
// The Default theme title bar is 30px; xfwm4 pixmap themes use their title-3 image height.
let xfwmEngine: XfwmEngine | null = null;
const titlebarHeight = (): number => xfwmEngine?.frameTop() ?? 30;

// Keep HTML process registration separate from window placement and focus.
const trackHtmlWindowProcess = (spec: WindowSpec, element: HTMLElement, close: () => void): (() => void) => {
	let live = true;
	let release: (() => void) | undefined;
	// vgtk service instances and native GTK frames have their own PIDs.
	if(nativeEnabled && spec.appId && !spec.appId.startsWith('native-')) {
		void import('./nativeSession').then(session => {
			if(live)release = session.trackPageWindowProcess([spec.appId!],close,pid=>{if(pid)element.dataset.processPid=String(pid);else delete element.dataset.processPid;});
		}).catch(console.error);
	}
	return () => {live = false;release?.();};
};

const defaultWallpaper = wallpaperUrl(DEFAULT_WALLPAPER_REL);
const wallpaperKey = 'vibeos.wallpaper';
const webLaunchersKey = 'vibeos.docklike.webapps.v1';

interface SavedWebLauncher {
	id: string;
	title: string;
	url: string;
	icon: string;
	width: number;
	height: number;
}

const webAppId = (url: string): string => {
	let hash = 2166136261;
	for(let i = 0; i < url.length; i++){
		hash ^= url.charCodeAt(i);
		hash = Math.imul(hash, 16777619);
	}
	return 'webapp:' + (hash >>> 0).toString(16);
};

const readWebLaunchers = (): SavedWebLauncher[] => {
	try {
		const raw = JSON.parse(localStorage.getItem(webLaunchersKey) || '[]') as unknown;
		if(!Array.isArray(raw))return [];
		return raw.filter((item): item is SavedWebLauncher => {
			try {
				if(!item || typeof item !== 'object')return false;
				const value = item as Record<string, unknown>;
				if(typeof value.url !== 'string' || value.url.length > 2048)return false;
				const url = new URL(value.url, location.origin);
				return ['http:', 'https:'].includes(url.protocol) &&
					typeof value.id === 'string' && value.id === webAppId(url.href) &&
					typeof value.title === 'string' && value.title.length <= 150 &&
					typeof value.icon === 'string' && value.icon.length <= 2048 &&
					typeof value.width === 'number' && value.width >= 200 && value.width <= 4096 &&
					typeof value.height === 'number' && value.height >= 120 && value.height <= 4096;
			}catch {return false;}
		}).slice(-40);
	}catch {return [];}
};

const persistWebLauncher = (launcher: SavedWebLauncher): void => {
	try {
		const saved = readWebLaunchers().filter((item) => item.id !== launcher.id);
		saved.push(launcher);
		localStorage.setItem(webLaunchersKey, JSON.stringify(saved.slice(-40)));
	}catch { /* storage may be blocked */ }
};

const create = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] => {
	const element = document.createElement(tag);
	if(className)element.className = className;
	if(text != null)element.textContent = text;
	return element;
};

// Hinted clients have their own minimum, which may be below the legacy
// HTML frame floor (e.g. a four-column terminal).
const hintedFrames = new WeakSet<HTMLElement>();
const readLayoutPx = (element: HTMLElement, prop: 'left' | 'top' | 'width' | 'height', offset: number): number => {
	if(offset !== 0)return offset;
	const parsed = Number.parseFloat(element.style[prop]);
	return Number.isFinite(parsed) ? parsed : offset;
};
const positionInsideDesktop = (
	element: HTMLElement,
	width: number,
	height: number,
	x: number,
	y: number,
	fitInside = false,
	area: PanelInsets = effectiveWorkarea(),
	viewportWidth = window.innerWidth,
	viewportHeight = window.innerHeight,
) => {
	const leftMargin = area.left;
	const rightBoundary = viewportWidth - area.right;
	const hinted = hintedFrames.has(element);
	const minWidth = hinted ? 1 : 120;
	const minHeight = hinted ? 1 : titlebarHeight();
	const desktopWidth = Math.max(minWidth, rightBoundary - leftMargin);
	const panelInset = area.top + area.bottom;
	const desktopHeight = viewportHeight;
	const rawWidth = Number.isFinite(width) && width > 0 ? width : readLayoutPx(element, 'width', element.offsetWidth);
	const rawHeight = Number.isFinite(height) && height > 0 ? height : readLayoutPx(element, 'height', element.offsetHeight);
	const safeWidth = Math.min(Math.max(minWidth, Number.isFinite(rawWidth) ? rawWidth : minWidth), desktopWidth);
	const safeHeight = Math.min(Math.max(minHeight, Number.isFinite(rawHeight) ? rawHeight : minHeight), Math.max(minHeight, desktopHeight - panelInset));
	const topMargin = area.top;
	const bottomBoundary = desktopHeight - area.bottom;
	const safeX = Number.isFinite(x) ? x : readLayoutPx(element, 'left', element.offsetLeft);
	const safeY = Number.isFinite(y) ? y : readLayoutPx(element, 'top', element.offsetTop);
	element.style.width = `${safeWidth}px`;
	element.style.height = `${safeHeight}px`;
	element.style.left = `${Math.min(Math.max(safeX, fitInside ? leftMargin : 60 - safeWidth), Math.max(leftMargin, rightBoundary - (fitInside ? safeWidth : 60)))}px`;
	const maxTop = Math.max(topMargin, bottomBoundary - (fitInside ? safeHeight : titlebarHeight()));
	element.style.top = `${fitInside && safeHeight >= desktopHeight - panelInset ? topMargin : Math.min(Math.max(safeY, topMargin), maxTop)}px`;
};

// the work area as a rectangle in page coordinates
const workareaRect = (): Rect => workareaRectFrom(effectiveWorkarea(), window.innerWidth, window.innerHeight);
const elementRect = (element: HTMLElement): Rect => ({
	x: element.offsetLeft, y: element.offsetTop, width: element.offsetWidth, height: element.offsetHeight,
});
// what the xfwm4 keyboard actions do to one window (registered by openWindow)
interface XfwmWindowOps {
	tile(mode: TileMode): void;
	toggleShade(): void;
	shade(on: boolean): void;
	toggleStick(): void;
	toggleAbove(): void;
	toggleFullscreen(): void;
	maximizeAxis(axis: 'horiz' | 'vert'): void;
	fill(axis: 'both' | 'horiz' | 'vert'): void;
	raise(): void;
	lower(): void;
	moveResize(mode: 'move' | 'resize'): void;
	openMenu(): void;
}
const xfwmWindowOps = new WeakMap<HTMLElement, XfwmWindowOps>();

// host: the page that embeds the desktop (src/dom/embed.ts), whose tabs the browser shows
let activeDesktopApi: DesktopAPI | null = null;

export function getActiveDesktopApi(): DesktopAPI | null {
	return activeDesktopApi;
}

export function bootDesktop(host?: BrowserHost): DesktopAPI | null {
	if (typeof location !== 'undefined' && location.pathname.startsWith('/electron-apps/vscode/app/')) return null;
	if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('vibeos_ide_runner') === '1') {
		void import('../electron/ideRunnerClient')
			.then((m) => m.bootIdeRunnerClient())
			.catch((error) => {
				console.error('Failed to boot IDE runner client', error);
			});
		return null;
	}
	const root = document.getElementById('vibeos-root');
	if(!root)throw new Error('Missing desktop root');
	if(root.dataset.booted === 'true')return null;
	root.dataset.booted = 'true';
	registerPortalGuestFs(portalGuestFs);
	installClipboardPage();
	performance.mark('vibeos:desktop-boot');
	// Full browser builds boot the native XFCE shell directly and keep the HTML panel hidden.
	// Inside the vibeNative desktop host, render the native HTML/CSS panel and wallpaper directly.
	const inVibeNativeHost = typeof (globalThis as { __vibeNativeLaunchXfceApp?: unknown }).__vibeNativeLaunchXfceApp === 'function';
	const useNativeShell = nativeEnabled && !inVibeNativeHost;
	root.dataset.nativeShell = useNativeShell ? 'booting' : 'legacy';
	if(useNativeShell)workarea = {top: 0, right: 0, bottom: 0, left: 0};
	if(host){
		setBrowserHost(host);
		setAssetPages(host.pages);
		setAssetResolver(host.assets);
		setEmulatorHost(host);
	}

	const wallpaper = create('div', 'vo-wallpaper');
	wallpaper.id = 'vo-wallpaper';
	wallpaper.setAttribute('aria-hidden', 'true');
	const windowsLayer = create('main', 'vo-windows');
	windowsLayer.id = 'vo-windows';
	windowsLayer.setAttribute('aria-label', 'Open applications');
	xfwmEngine = createXfwmEngine(root, windowsLayer);
	trackXfwmInput();
	installEasyClickModifier();
	installFullscreenMode();
	installXfwmEffects(root);
	installXfwmZoom(root);
	installXsettings();
	const panel = create('header', 'vo-panel');
	const launcher = create('button', 'vo-applications', 'Applications');
	launcher.type = 'button';
	launcher.setAttribute('aria-haspopup', 'menu');
	launcher.setAttribute('aria-expanded', 'false');
	const launcherImage = create('img');
	launcherImage.src = iconUrl('applications-button.png');
	launcherImage.alt = '';
	launcher.textContent = '';
	launcher.prepend(launcherImage);
	const launcherCaption = document.createElement('span');
	launcherCaption.textContent = 'Applications';
	launcher.append(launcherCaption);
	const clock = create('time', 'vo-clock');
	clock.title = 'Local date and time';
	clock.tabIndex = 0;
	clock.setAttribute('aria-label', 'Local date and time');
	const taskButtons = create('div', 'vo-panel-tasks');
	panel.append(launcher, taskButtons, clock);
	// an embedding host's way back to its own view, placed by the panel's layout (panelPlugins.ts)
	let leave: HTMLButtonElement | undefined;
	if(host){
		leave = create('button', 'vo-applications vo-leave', host.leaveLabel);
		leave.type = 'button';
		leave.title = `Back to ${host.leaveLabel}`;
		leave.addEventListener('click', (event) => {
			event.stopPropagation();
			host.leave();
		});
		launcher.after(leave);
	}
	const applicationMenu = create('nav', 'vo-application-menu');
	applicationMenu.setAttribute('role', 'menu');
	applicationMenu.setAttribute('aria-label', 'Applications');
	applicationMenu.tabIndex = -1;
	applicationMenu.hidden = true;
	root.append(wallpaper, windowsLayer, panel, applicationMenu);
	// The boot screen in the full build's page (src/pages/index.astro) covers the
	// desktop from the first paint and fades off once data-native-shell leaves
	// booting and starting. It is removed after that fade, so a later state
	// change (a native shell that ends, or a second start) never shows it again.
	const loader = document.getElementById('vo-loader');
	if(loader){
		if(!nativeEnabled)loader.remove();
		else loader.addEventListener('transitionend', event => {
			if(event.target !== loader || event.propertyName !== 'opacity')return;
			if(root.dataset.nativeShell === 'native' || root.dataset.nativeShell === 'legacy')loader.remove();
		});
	}
	// Xfce intelligently hides a panel when another window overlaps it, not
	// merely because that window has focus. The panel manager measures every
	// panel from its untransformed geometry so hiding does not oscillate.
	const measurePanelOcclusion = () => panelPlugins?.updateOcclusion();
	let panelOcclusionQueued = false;
	const schedulePanelOcclusion = () => {
		if(panelOcclusionQueued)return;
		panelOcclusionQueued = true;
		requestAnimationFrame(() => {
			panelOcclusionQueued = false;
			measurePanelOcclusion();
		});
	};
	// Observe only window shells, not every child mutation from terminals,
	// browsers or games running inside their content.
	const occlusionObserver = new MutationObserver(schedulePanelOcclusion);
	occlusionObserver.observe(windowsLayer,{childList:true});
	const panelSizeObserver = new ResizeObserver(() => {
		schedulePanelOcclusion();
		scheduleSyncMeasuredWorkarea();
	});
	panelSizeObserver.observe(panel);
	const observedDockNodes = new WeakSet<Element>();
	const observeDockElements = (): void => {
		const selector = '.vo-panel, .docklike-bar, [data-wm-kind="dock"] > *, [data-wm-kind="dock"] [data-vgtk-shell-painted="panel"], .xfce4-panel[data-vgtk-shell-painted]';
		for(const el of root.querySelectorAll<HTMLElement>(selector)){
			if(!observedDockNodes.has(el)){
				observedDockNodes.add(el);
				panelSizeObserver.observe(el);
			}
		}
	};
	let syncMeasuredWorkareaFn = (): void => {};
	let workareaSyncQueued = false;
	const scheduleSyncMeasuredWorkarea = (): void => {
		if(workareaSyncQueued)return;
		workareaSyncQueued = true;
		requestAnimationFrame(() => {
			workareaSyncQueued = false;
			observeDockElements();
			syncMeasuredWorkareaFn();
		});
	};
	const dockMountObserver = new MutationObserver(() => {
		scheduleSyncMeasuredWorkarea();
	});
	dockMountObserver.observe(root, {childList: true, subtree: false});
	window.addEventListener('vibeos:native-shell-painted', scheduleSyncMeasuredWorkarea);
	window.addEventListener('resize',schedulePanelOcclusion);
	const scheduleIdleAfterPaint = (task: () => void, timeout = 1500, fallbackDelay = 0): void => {
		const schedule = (): void => {
			const ric = (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number })
				.requestIdleCallback;
			if(typeof ric === 'function')ric(task, {timeout});
			else window.setTimeout(task, fallbackDelay);
		};
		if(typeof requestAnimationFrame === 'function')requestAnimationFrame(schedule);
		else schedule();
	};
	let mouseSettings = readMouseSettings();
	applyMouseSettings(root, mouseSettings);
	scheduleIdleAfterPaint(() => {
		initCursorTheme();
		installPointerLockCursor();
	}, 800, 0);
	window.addEventListener('vibeos:mouse-changed', () => {
		mouseSettings = readMouseSettings();
		applyMouseSettings(root, mouseSettings);
	});

	let topWindow = 100;
	let serial = 0;
	// Only one interactive pointer move/resize may be active at a time across the desktop.
	let activePointerOpStop: (() => void) | null = null;
	// raise_on_focus: the pending delayed raise
	let raiseTimer = 0;
	// wrap_workspaces and wrap_windows (workspaces.c, the edge windows of
	// screen.c): wrap_resistance pointer motions against the left or right
	// screen edge switch to the workspace beyond it, carrying a window that is
	// being moved. A page cannot warp the pointer to the other edge, so the
	// pointer has to leave the edge before it can wrap again.
	let edgeHits = 0;
	let edgeArmed = true;
	let cachedViewportWidth = window.innerWidth;
	const edgeWrap = (clientX: number, dragged: HTMLElement | null): void => {
		const side = clientX <= 0 ? -1 : clientX >= cachedViewportWidth - 1 ? 1 : 0;
		if(!side){
			edgeHits = 0;
			edgeArmed = true;
			return;
		}
		if(!edgeArmed || !xfwmOption(dragged ? '/general/wrap_windows' : '/general/wrap_workspaces'))return;
		const spaces = getWorkspaces();
		if(!spaces || spaces.count() < 2)return;
		if(++edgeHits < Math.max(5, Math.min(100, xfwmOption('/general/wrap_resistance'))))return;
		edgeHits = 0;
		edgeArmed = false;
		moveInLayout(spaces, 0, side, dragged);
	};
	const windowHandles = new Map<HTMLElement, DesktopWindow>();
	let windowsHiddenForDesktop: DesktopWindow[] = [];
	let showingDesktop = false;
	let wmHostChanged = (): void => {};
	let exitShowingDesktop = (): void => {};
	const restoreWindows = new WeakMap<HTMLElement, () => void>();
	// transient windows (dialogs) and their parents, modal ones, and the
	// transients minimized along with their parent
	const transientParents = new Map<HTMLElement, HTMLElement>();
	const modalWindows = new Set<HTMLElement>();
	const minimizedWithParent = new Set<HTMLElement>();
	const stackBase = (node: HTMLElement): number => node.classList.contains('vo-always-on-top') ? 1000000 : 0;
	const transientsOf = (parent: HTMLElement): HTMLElement[] => [...transientParents]
		.filter(([child, owner]) => owner === parent && child.isConnected)
		.map(([child]) => child)
		.sort((a, b) => Number(a.style.zIndex) - Number(b.style.zIndex));
	// xfwm4 keeps a transient above its parent: raising the parent raises its
	// transients with it, in their order
	const raiseTransients = (parent: HTMLElement): void => {
		for(const child of transientsOf(parent)){
			topWindow++;
			child.style.zIndex = String(stackBase(child) + topWindow);
			raiseTransients(child);
		}
	};
	// the visible modal transient that takes the activation of PARENT
	const modalOf = (parent: HTMLElement): HTMLElement | null => {
		for(const child of transientsOf(parent).reverse()){
			if(child.hidden || !modalWindows.has(child))continue;
			return modalOf(child) ?? child;
		}
		return null;
	};
	// set once the GTK window manager is installed (below)
	let gtkWmLayoutChanged = (): void => {};
	let nativeShellChanged = (): void => {};
	let refreshApplicationMenu = (): void => {};
	let legacyWorkarea: PanelInsets = {...workarea};
	let nativeShellPreparing = false;
	let nativeShellActive = false;

	// xfwm4 only hands focus to, cycles and hides windows of the current workspace;
	// activating a window elsewhere would make src/dom/workspaces.ts switch to it.
	const onCurrentWorkspace = (node: HTMLElement): boolean => !node.hidden && !node.classList.contains('vo-workspace-hidden');
	const activateTopWindow = (exclude?: HTMLElement): void => {
		const remaining = [...windowsLayer.querySelectorAll<HTMLElement>('.vo-window')]
			.filter(node => node !== exclude && !node.classList.contains('vo-window-closing') && onCurrentWorkspace(node));
		remaining.sort((a, b) => Number(a.style.zIndex) - Number(b.style.zIndex));
		const nextTop = remaining.at(-1);
		if(!nextTop)return;
		const nextHandle = windowHandles.get(nextTop);
		if(nextHandle)nextHandle.focus();
		else nextTop.classList.add('vo-active');
	};
	let docklike: DocklikeTaskbar | null = null;
	let panelPlugins: PanelManager | null = null;
	let dismissMenus = () => {};
	let savedWallpaper = defaultWallpaper;
	try { savedWallpaper = localStorage.getItem(wallpaperKey) || defaultWallpaper; } catch { /* private browsing */ }
	let xfceLayoutReady = false;
	const changeWallpaper = (value: string) => {
		if(/^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(value)) {
			wallpaper.style.backgroundImage = 'none';
			wallpaper.style.backgroundColor = value;
		} else if(/^wallpapers\/[\w-]+\.png$/i.test(value)) {
			wallpaper.style.backgroundColor = '#1e79d4';
			wallpaper.style.backgroundImage = `url("${iconUrl(value)}")`;
		} else if(/^\/wallpapers\/[^"\\<>]+$/i.test(value)) {
			wallpaper.style.backgroundColor = '#1e79d4';
			wallpaper.style.backgroundImage = `url("${value}")`;
		} else return;
		savedWallpaper = value;
		try { localStorage.setItem(wallpaperKey, value); } catch { /* storage unavailable */ }
		if(xfceLayoutReady && xfconf.getProperty('xfdesktop','/backdrop/screen0/monitor0/workspace0/last-image') !== value){
			xfconf.setProperty('xfdesktop','/backdrop/screen0/monitor0/workspace0/last-image',value);
		}
	};
	changeWallpaper(savedWallpaper);
	try {
		if(!localStorage.getItem('vibeos.xfconf.v1') && savedWallpaper !== defaultWallpaper)
			xfconf.setProperty('xfdesktop','/backdrop/screen0/monitor0/workspace0/last-image',savedWallpaper);
	} catch { /* storage unavailable */ }
	// xfwm4 keeps margin_top, _right, _bottom and _left free like a panel
	// strut: the work area edge is the larger of the two (workspaceUpdateArea ())
	let rawWorkarea: PanelInsets = {...workarea};
	let dockInsets: PanelInsets = {top: 0, right: 0, bottom: 0, left: 0};
	const applyWorkarea = (raw: PanelInsets, preserveHtmlWindows = false): void => {
		rawWorkarea = {...raw};
		// Include live measured top panel and bottom dock heights (even autohide-intelligently
		// docks like panel-2) so --vo-workarea-top/bottom, initial VM placement, and maximize
		// all clear both bars cleanly.
		const measuredTop = measureTopPanelInset();
		const measuredBottom = measureBottomDockInset();
		const next: PanelInsets = {
			top: Math.max(raw.top, dockInsets.top, measuredTop, xfwmOption('/general/margin_top')),
			right: Math.max(raw.right, dockInsets.right, xfwmOption('/general/margin_right')),
			bottom: Math.max(raw.bottom, dockInsets.bottom, measuredBottom, xfwmOption('/general/margin_bottom')),
			left: Math.max(raw.left, dockInsets.left, xfwmOption('/general/margin_left')),
		};
		for(const edge of ['top', 'right', 'bottom', 'left'] as const)
			root.style.setProperty('--vo-workarea-' + edge, next[edge] + 'px');
		const changed = (['top', 'right', 'bottom', 'left'] as const).some(edge => workarea[edge] !== next[edge]);
		workarea = {...next};
		if(changed)for(const element of windowsLayer.querySelectorAll<HTMLElement>('.vo-window')){
			if(element.hidden || isWindowInteractivelyMovingOrResizing(element))continue;
			if(element.classList.contains('vo-maximized'))fillWorkarea(element);
			else if(!preserveHtmlWindows || element.hasAttribute('data-gtk-surface') ||
				element.dataset.appId === 'vibebox-runtime' ||
				element.dataset.appId?.startsWith('native-') || element.querySelector('[data-native-port]')){
				const prevW = readLayoutPx(element, 'width', element.offsetWidth);
				const prevH = readLayoutPx(element, 'height', element.offsetHeight);
				positionInsideDesktop(
					element,
					prevW,
					prevH,
					readLayoutPx(element, 'left', element.offsetLeft),
					readLayoutPx(element, 'top', element.offsetTop),
					true,
				);
				if(element.dataset.appId === 'vibebox-runtime' &&
					(readLayoutPx(element, 'width', element.offsetWidth) !== prevW ||
						readLayoutPx(element, 'height', element.offsetHeight) !== prevH)){
					element.dispatchEvent(new Event('vibeos:workarea-clamped'));
				}
			}
		}
		if(changed){gtkWmLayoutChanged();wmHostChanged();}
		schedulePanelOcclusion();
	};
	syncMeasuredWorkareaFn = (): void => {
		const measuredTop = measureTopPanelInset();
		const measuredBottom = measureBottomDockInset();
		const wantTop = Math.max(rawWorkarea.top, dockInsets.top, measuredTop, xfwmOption('/general/margin_top'));
		const wantBottom = Math.max(rawWorkarea.bottom, dockInsets.bottom, measuredBottom, xfwmOption('/general/margin_bottom'));
		if(wantTop !== workarea.top || wantBottom !== workarea.bottom){
			applyWorkarea(rawWorkarea, true);
		}
	};
	observeDockElements();
	xfconf.subscribe((change) => {
		if(/^\/general\/margin_/.test(change.path))applyWorkarea(rawWorkarea);
	}, {channel: 'xfwm4'});
	createXfceLayoutController({
		root, changeWallpaper,
		onChange(state){
			legacyWorkarea = {...state.workarea};
			if(nativeShellActive){
				applyWorkarea(nativePanelWorkarea());
				return;
			}
			// no panel strut until a real panel exists. Zero is not a drawn panel.
			if(root.dataset.nativeShell === 'booting' || root.dataset.nativeShell === 'starting'){
				applyWorkarea({top: 0, right: 0, bottom: 0, left: 0});
				return;
			}
			applyWorkarea(legacyWorkarea);
		}
	});
	xfceLayoutReady = true;

	// the frames placement and snapping avoid: the shown windows of the
	// current workspace other than SELF
	const otherWindowRects = (self: HTMLElement | null): Rect[] =>
		[...windowsLayer.querySelectorAll<HTMLElement>(':scope > .vo-window')]
			.filter(node => node !== self && !node.hidden && !node.classList.contains('vo-window-closing') && onCurrentWorkspace(node) && !node.classList.contains('vo-xfwm-fullscreen'))
			.map(elementRect);
	const openWindow = (spec: WindowSpec): DesktopWindow => {
		const outerWidth = Math.max(spec.geometryHints ? 1 : spec.minWidth ?? 220, spec.width ?? 500);
		// The original cwindow draws an extra 20px of frame beneath its height.
		const outerHeight = Math.max(spec.geometryHints ? 1 : (spec.minHeight ?? 100) + 20, (spec.height ?? 418) + 20);
		const isFrameless = Boolean(spec.chrome || spec.frameless);
		const element = create('section', 'vo-window');
		if(isFrameless)element.classList.add('vo-window-chrome');
		if(spec.frameless)element.classList.add('vo-window-frameless');
		element.setAttribute('role', 'dialog');
		element.setAttribute('aria-label', spec.title);
		element.dataset.appId = spec.appId ?? '';
		element.dataset.windowId = `vo-window-${++serial}`;
		const extendedIdentity = nativeEnabled && nativeKernelFeaturesWanted();
		let appIdentity: WindowApplicationIdentity = {desktopId: spec.desktopId, program: spec.program};
		let launchId = windowDesktopId(spec.appId);
		let explicitIcon = spec.icon !== undefined;
		const application = () => resolveWindowApplication(appIdentity, launchId, applicationEntries());
		const publishApplication = () => {
			const desktopId = extendedIdentity ? application().desktopId : launchId;
			if(desktopId)element.dataset.desktopId = desktopId;
			else delete element.dataset.desktopId;
			if(extendedIdentity && appIdentity.program)element.dataset.windowProgram = appIdentity.program;
			else delete element.dataset.windowProgram;
		};
		publishApplication();
		const titlebar = create('div', 'vo-titlebar');
		const titleIcon = create('img', 'vo-title-icon');
		titleIcon.alt = '';
		titleIcon.draggable = false;
		const applicationIcon = () => {
			const entry = extendedIdentity ? application().entry : undefined;
			return entry?.icon ? entryIcon(entry.icon) : 'categories/24/applications-system.png';
		};
		titleIcon.src = iconUrl(spec.icon ?? applicationIcon());
		const title = create('span', 'vo-window-title', spec.title);
		const controls = create('div', 'vo-window-controls');
		const minButton = create('button', 'vo-window-minimize');
		minButton.type = 'button';
		minButton.title = 'Minimize window';
		minButton.setAttribute('aria-label', 'Minimize window');
		const maxButton = create('button', 'vo-window-maximize');
		maxButton.type = 'button';
		maxButton.title = 'Maximize window';
		maxButton.setAttribute('aria-label', 'Maximize window');
		const closeButton = create('button', 'vo-window-close');
		closeButton.type = 'button';
		closeButton.title = `Close ${spec.title}`;
		closeButton.setAttribute('aria-label', `Close ${spec.title}`);
		// xfwm4 shade (S) and stick (T) buttons, shown when /general/button_layout lists them.
		const shadeButton = create('button', 'vo-window-shade');
		shadeButton.type = 'button';
		shadeButton.title = 'Shade window';
		shadeButton.setAttribute('aria-label', 'Shade window');
		const stickButton = create('button', 'vo-window-stick');
		stickButton.type = 'button';
		stickButton.title = 'Always on visible workspace';
		stickButton.setAttribute('aria-label', 'Always on visible workspace');
		stickButton.setAttribute('aria-pressed', 'false');
		const hideWindowButton = (button: HTMLButtonElement): void => {
			button.hidden = true;
			button.dataset.xfwmHidden = 'true';
			button.style.display = 'none';
		};
		const applyToolWindowButtons = (): void => {
			hideWindowButton(minButton);
			hideWindowButton(maxButton);
			hideWindowButton(shadeButton);
			hideWindowButton(stickButton);
		};
		if(spec.resizable === false){
			hideWindowButton(maxButton);
		}
		// The browser's integrated tab strip and frameless windows keep minimize, maximize and close controls.
		if(isFrameless)controls.append(minButton, maxButton, closeButton);
		else controls.append(stickButton, shadeButton, minButton, maxButton, closeButton);
		titlebar.append(titleIcon, title, controls);
		const content = create('div', 'vo-window-content');
		element.append(titlebar, content);
		windowsLayer.append(element);
		const stateListeners = new Set<(state: { maximized: boolean; focused: boolean }) => void>();
		let lastEmittedMaximized = false;
		let lastEmittedFocused = false;
		const emitStateChange = (): void => {
			if(stateListeners.size === 0)return;
			const nextMaximized = element.classList.contains('vo-maximized');
			const nextFocused = !element.hidden && !element.classList.contains('vo-window-closing') && element.classList.contains('vo-active');
			if(nextMaximized === lastEmittedMaximized && nextFocused === lastEmittedFocused)return;
			lastEmittedMaximized = nextMaximized;
			lastEmittedFocused = nextFocused;
			const snapshot = { maximized: nextMaximized, focused: nextFocused };
			for(const listener of [...stateListeners]){
				try { listener(snapshot); } catch { /* ignore listener errors */ }
			}
		};
		const windowGeometryObserver = new MutationObserver((records) => {
			let classChanged = false;
			for(let i = 0; i < records.length; i++){
				if(records[i].attributeName === 'class'){
					classChanged = true;
					break;
				}
			}
			if(classChanged && (element.classList.contains('vo-win32-toolwindow') || element.classList.contains('vo-transient-dialog'))){
				applyToolWindowButtons();
			}
			// Defer panel occlusion and native shell notifications until interactive drag/resize ends
			// so dragging windows over live VMs only mutates the dragged frame's geometry per RAF.
			if(!isWindowInteractivelyMovingOrResizing(element)){
				schedulePanelOcclusion();
				nativeShellChanged();
			}
			emitStateChange();
		});
		windowGeometryObserver.observe(element,{attributes:true,attributeFilter:['style','class','hidden']});
		// Explicit coordinates and centered-dialog hints remain client hints.
		// Always place unpositioned windows inside the actual workarea.
		const placeInitial = (width: number, height: number) => {
			const frozen = frozenPlacementEnabled();
			const area = workareaRect();
			const round = frozen ? Math.round : Math.trunc;
			const placed = spec.position === 'center'
				? {x: area.x + Math.max(0, round((area.width - width) / 2)), y: area.y + Math.max(0, round((area.height - height) / 2))}
				: spec.x != null || spec.y != null
					? {x: spec.x ?? 50, y: spec.y ?? 50}
					: frozen
						? xfwmPlaceFrozen(width, height, area, otherWindowRects(element))
						: xfwmPlace(width, height, area, otherWindowRects(element), {left: 0, top: isFrameless ? 0 : titlebarHeight()});
			return {x: spec.x ?? placed.x, y: spec.y ?? placed.y};
		};
		let geometryHints: ClientGeometryHints | undefined;
		const setGeometryHints = (hints?: ClientGeometryHints): void => {
			geometryHints = hints && copyGeometryHints(hints);
			if(geometryHints)hintedFrames.add(element);
			else hintedFrames.delete(element);
			element.style.minWidth = geometryHints ? '1px' : '';
			element.style.minHeight = geometryHints ? '1px' : '';
		};
		const frameExtents = () => ({
			width: Math.max(0,element.offsetWidth - content.offsetWidth),
			height: Math.max(0,element.offsetHeight - content.offsetHeight),
		});
		const constrainWidth = (width: number, limit = workareaRect().width, extent?: number): number => {
			if(!geometryHints)return width;
			const extents = extent ?? frameExtents().width;
			return constrainClientAxis(width - extents, geometryHints.baseWidth, geometryHints.minWidth,
				geometryHints.widthInc, limit - extents) + extents;
		};
		const constrainHeight = (height: number, limit = workareaRect().height, extent?: number): number => {
			if(!geometryHints)return height;
			const extents = extent ?? frameExtents().height;
			return constrainClientAxis(height - extents, geometryHints.baseHeight, geometryHints.minHeight,
				geometryHints.heightInc, limit - extents) + extents;
		};
		setGeometryHints(spec.geometryHints);
		const {x: initialX, y: initialY} = placeInitial(outerWidth, outerHeight);

		// a new window always opens fully inside the workarea (AGENTS.md); the
		// partial off-screen allowance in positionInsideDesktop is for dragging
		positionInsideDesktop(element, outerWidth, outerHeight, initialX, initialY, true);
		if(geometryHints){
			// The native host follows with the final initial requisition;
			// constrain the provisional map too, using the actual frame extents.
			const width = constrainWidth(outerWidth), height = constrainHeight(outerHeight);
			const at = placeInitial(width,height);
			positionInsideDesktop(element,width,height,at.x,at.y,true);
		}
		let maximized = false;
		let minimized = false;
		let alwaysOnTop = false;
		let windowMenu: WindowContextMenu | null = null;
		let restoreBounds: {left: number; top: number; width: number; height: number} | null = null;
		let dockHandle: DockWindowHandle | null = null;
		let unregisterDock = () => {};
		const refreshApplication = () => {
			publishApplication();
			if(!explicitIcon){
				const src = iconUrl(applicationIcon());
				if(titleIcon.getAttribute('src') !== src)titleIcon.src = src;
			}
			if(dockHandle){
				dockHandle.icon = titleIcon.src;
				docklike?.refreshWindow(dockHandle);
			}
			nativeShellChanged();
			wmHostChanged();
		};
		const stopApplicationRefresh = extendedIdentity ? onApplicationsChanged(refreshApplication) : () => {};
		const dragCleanups: Array<() => void> = [];
		let replacementTitlebar: HTMLElement | null = null;
		const titlebarTarget = (target: EventTarget | null): boolean =>
			target instanceof Element && !target.closest('button, a, input, select, textarea, [role="tab"], [data-no-window-drag]');
		const restoreVisibility = () => {
			if(!minimized)return;
			minimized = false;
			element.hidden = false;
			element.inert = false;
			docklike?.refreshAll();
		};
		// set while a window opened without focus (focus_new off) has not been activated yet.
		let unfocusedSince: Element | null = null;
		// the control that last had keyboard focus in this window, like a GTK window's focus widget.
		let lastFocused: HTMLElement | null = null;
		let pointerActivation = false;
		// Frozen reference client focus is the default; retain the old path for diagnostics.
		const frameFocusEnabled = new URLSearchParams(location.search).get('xfwm-upstream-frame-focus') !== '1';
		const isFrameTarget = (target: EventTarget | null): boolean =>
			target instanceof Element && (target.closest('.vo-titlebar, .vo-resize, .vo-xfwm-part, .vo-xfwm-side, .vo-window-controls') !== null ||
				(!!replacementTitlebar?.contains(target) && titlebarTarget(target)));
		const focus = (raise = true, frameActivation = false) => {
			if(!element.isConnected)return;
			if(showingDesktop)exitShowingDesktop();
			unfocusedSince = null;
			restoreVisibility();
			// the transients minimized with this window come back with it
			for(const child of transientsOf(element)){
				if(!minimizedWithParent.delete(child))continue;
				child.hidden = false;
				child.inert = false;
			}
			dismissMenus();
			window.clearTimeout(raiseTimer);
			if(raise){
				topWindow++;
				element.style.zIndex = String((alwaysOnTop ? 1000000 : 0) + topWindow);
				raiseTransients(element);
			}else if(xfwmOption('/general/raise_on_focus')){
				// clientFocus () with raise_on_focus: the focused window comes up
				// after raise_delay unless the focus moved on before
				raiseTimer = window.setTimeout(() => {
					if(!element.isConnected || !element.classList.contains('vo-active'))return;
					topWindow++;
					element.style.zIndex = String((alwaysOnTop ? 1000000 : 0) + topWindow);
					raiseTransients(element);
				}, Math.max(5, Math.min(2000, xfwmOption('/general/raise_delay'))));
			}
			// a modal transient keeps the activation while it is open
			const modal = modalOf(element);
			const modalHandle = modal ? windowHandles.get(modal) : undefined;
			if(modalHandle){
				modalHandle.focus();
				return;
			}
			for(const node of windowsLayer.querySelectorAll('.vo-window'))node.classList.toggle('vo-active', node === element);
			// Keep the old focus path only when explicitly requested.
			const current = document.activeElement;
			const inside = current instanceof Node && element.contains(current);
			if(!frameFocusEnabled){
				if(!pointerActivation && !inside){
					if(lastFocused?.isConnected && element.contains(lastFocused) && !element.hidden)lastFocused.focus({preventScroll: true});
					else if(current instanceof HTMLElement && current.closest('.vo-window'))current.blur();
				}
			}else if(!pointerActivation && (!inside || (frameActivation && isFrameTarget(current)))){
				// Frame activation restores the client, never a decoration button.
				if(lastFocused?.isConnected && element.contains(lastFocused) && !element.hidden)
					lastFocused.focus({preventScroll: true});
				const restored = document.activeElement;
				if(!element.contains(restored) || isFrameTarget(restored)){
					const holder = content.querySelector<HTMLElement>('.vo-gtk-holder');
					if(holder)holder.focus({preventScroll: true});
					else{
						content.tabIndex = -1;
						content.focus({preventScroll: true});
					}
				}
			}
			docklike?.refreshAll();
		};
		const onHostBlur = () => {
			// An iframe can retain document.activeElement while its OS window is
			// minimized. Host focus changes must never resurrect that window.
			if(minimized || element.hidden)return;
			if(document.activeElement instanceof HTMLIFrameElement && element.contains(document.activeElement))focus();
		};
		// One shared listener per window, so repeated mutations do not stack
		// handlers. A browser tab iframe can move to another window with
		// moveBefore, so ignore frames this window no longer contains.
		const onFrameFocus = (event: Event) => {
			if(!(event.currentTarget instanceof Node) || !element.contains(event.currentTarget))return;
			if(!minimized && !element.hidden)focus();
		};
		const trackIframes = (records: MutationRecord[]) => {
			for(const record of records){
				for(const node of record.addedNodes){
					if(!(node instanceof Element))continue;
					if(node.tagName === 'IFRAME')node.addEventListener('focus', onFrameFocus);
					else if(node.childElementCount > 0){
						for(const frame of node.getElementsByTagName('iframe'))frame.addEventListener('focus', onFrameFocus);
					}
				}
			}
		};
		const frameObserver = new MutationObserver(trackIframes);
		frameObserver.observe(content, {childList: true, subtree: true});
		window.addEventListener('blur', onHostBlur);
		let onDestroy: void | (() => void);
		let closed = false;
		let clientPaint: ClientPaintHost | undefined;
		let activeWindowOpStop: (() => void) | null = null;
		const close = (force = false) => {
			if(closed || (!force && spec.beforeClose && spec.beforeClose() === false))return;
			closed = true;
			activeWindowOpStop?.();
			// Hide the entire frame synchronously before teardown removes backgrounds or surfaces
			// so window titlebar buttons never flash without a frame behind them.
			element.classList.add('vo-window-closing');
			clientPaint?.dispose();
			releaseProcess();
			try { onDestroy?.(); } finally {
				windowGeometryObserver.disconnect();
				stateListeners.clear();
				windowMenu?.dispose();
				for(const cleanup of dragCleanups)cleanup();
				unregisterDock();
				stopApplicationRefresh();
				windowHandles.delete(element);
				transientParents.delete(element);
				modalWindows.delete(element);
				minimizedWithParent.delete(element);
				windowsHiddenForDesktop = windowsHiddenForDesktop.filter(window => window.element !== element);
				frameObserver.disconnect();
				window.removeEventListener('blur', onHostBlur);
				element.remove();
				nativeShellChanged();
			}
			activateTopWindow(element);
			docklike?.refreshAll();
		};
		const releaseProcess = trackHtmlWindowProcess(spec, element, () => close(true));
		const minimize = () => {
			if(closed || minimized)return;
			activeWindowOpStop?.();
			minimized = true;
			// out of sight and reach but still laid out (desktop.css): a frame in it keeps its
			// document's scroll, focus and selection, which display: none would lose
			element.hidden = true;
			element.inert = true;
			element.classList.remove('vo-active');
			for(const child of transientsOf(element)){
				if(child.hidden)continue;
				child.hidden = true;
				child.inert = true;
				child.classList.remove('vo-active');
				minimizedWithParent.add(child);
			}
			activateTopWindow(element);
			docklike?.refreshAll();
		};
		let shadedHeight = 0;
		const toggleShade = () => {
			if(closed)return;
			focus();
			if(element.classList.contains('vo-shaded')){
				element.classList.remove('vo-shaded');
				element.style.height = `${shadedHeight}px`;
			}else{
				shadedHeight = element.offsetHeight;
				const shadeHeight = replacementTitlebar ? replacementTitlebar.offsetHeight : titlebar.offsetHeight + (maximized ? 0 : xfwmEngine?.frameBottom() ?? 0);
				element.classList.add('vo-shaded');
				element.style.height = `${shadeHeight}px`;
			}
			shadeButton.title = element.classList.contains('vo-shaded') ? 'Unshade window' : 'Shade window';
			shadeButton.setAttribute('aria-label', shadeButton.title);
		};
		const toggleStick = () => {
			const sticky = element.classList.toggle('vo-sticky');
			stickButton.setAttribute('aria-pressed', String(sticky));
		};
		const toggleMaximize = () => {
			if(closed)return;
			focus();
			if(element.classList.contains('vo-shaded'))toggleShade();
			if(maximized && restoreBounds){
				maximized = false;
				element.classList.remove('vo-maximized');
				positionInsideDesktop(element, restoreBounds.width, restoreBounds.height, restoreBounds.left, restoreBounds.top);
				restoreBounds = null;
			}else{
				restoreBounds = {
					left: element.offsetLeft,
					top: element.offsetTop,
					width: element.offsetWidth,
					height: element.offsetHeight,
				};
				maximized = true;
				element.classList.add('vo-maximized');
				fillWorkarea(element);
			}
			maxButton.title = maximized ? 'Restore window' : 'Maximize window';
			maxButton.setAttribute('aria-label', maxButton.title);
			emitStateChange();
		};
		type Bounds = {left: number; top: number; width: number; height: number};
		const saveBounds = (): Bounds => ({left: element.offsetLeft, top: element.offsetTop, width: element.offsetWidth, height: element.offsetHeight});
		// tile_*_key and tile_on_move (clientTile ()): the size before tiling
		let tiled: TileMode | null = null;
		let tileRestore: Bounds | null = null;
		const untile = (): Bounds | null => {
			const bounds = tileRestore;
			tiled = null;
			tileRestore = null;
			delete element.dataset.xfwmTiled;
			return bounds;
		};
		const tile = (mode: TileMode): void => {
			if(closed)return;
			if(tiled === mode){
				const bounds = untile();
				if(bounds)positionInsideDesktop(element, bounds.width, bounds.height, bounds.left, bounds.top, true);
				return;
			}
			if(maximized)toggleMaximize();
			if(element.classList.contains('vo-shaded'))toggleShade();
			tileRestore ??= saveBounds();
			tiled = mode;
			element.dataset.xfwmTiled = mode;
			const rect = xfwmTileRect(mode, workareaRect());
			positionInsideDesktop(element, rect.width, rect.height, rect.x, rect.y, true);
		};
		// box_move and box_resize: xfwm4 draws an outline and moves the
		// window once at the end
		const outline = (): HTMLElement => {
			const box = create('div', 'vo-xfwm-outline');
			box.setAttribute('aria-hidden', 'true');
			if(geometryHints)hintedFrames.add(box);
			Object.assign(box.style, {left: element.style.left, top: element.style.top, width: element.style.width, height: element.style.height});
			windowsLayer.append(box);
			return box;
		};
		const resizeCursorFor = (edge: ResizeEdge): string => {
			if(edge === 'left' || edge === 'right')return 'var(--vo-cursor-ew, ew-resize)';
			if(edge === 'top' || edge === 'bottom')return 'var(--vo-cursor-ns, ns-resize)';
			if(edge === 'top-left' || edge === 'bottom-right')return 'var(--vo-cursor-nwse, nwse-resize)';
			return 'var(--vo-cursor-nesw, nesw-resize)';
		};
		const startMove = (event: PointerEvent, handle: HTMLElement, point: PointerPoint = pagePoint, firstMotion?: PointerEvent): void => {
			if(closed || element.classList.contains('vo-xfwm-fullscreen'))return;
			if(maximized && !xfwmOption('/general/restore_on_move'))return;
			const startPoint = point(event);
			if(!Number.isFinite(startPoint.x) || !Number.isFinite(startPoint.y))return;
			activePointerOpStop?.();
			const {x: startX, y: startY} = startPoint;
			let startLeft = readLayoutPx(element, 'left', element.offsetLeft);
			let startTop = readLayoutPx(element, 'top', element.offsetTop);
			focus();
			// Disable iframe pointer-events immediately on pointerdown so VM/web iframes
			// cannot steal pointer events before the 3px drag threshold mounts .vo-resize-shield.
			// Keep .vo-resize-shield deferred until movement exceeds 3px so double-click on
			// .vo-titlebar is never intercepted.
			document.body.classList.add('vo-dragging');
			try { handle.setPointerCapture(event.pointerId); } catch { /* synthetic or detached */ }
			const shield = create('div', 'vo-resize-shield');
			shield.style.cursor = 'var(--vo-cursor-default, default)';
			let shieldMounted = false;
			let moved = false;
			let box: HTMLElement | null = null;
			let moving: HTMLElement = element;
			let dragWidth = readLayoutPx(element, 'width', element.offsetWidth);
			let dragHeight = readLayoutPx(element, 'height', element.offsetHeight);
			let previous: Rect = {x: startLeft, y: startTop, width: dragWidth, height: dragHeight};
			let pendingTile: TileMode | 'maximize' | null = null;
			let dragViewportW = window.innerWidth;
			let dragViewportH = window.innerHeight;
			let dragWorkarea = effectiveWorkarea();
			let dragArea = workareaRectFrom(dragWorkarea, dragViewportW, dragViewportH);
			let dragOthers = otherWindowRects(element);
			let stopped = false;
			let rafId = 0;
			let pendingCoords: {x: number; y: number} | null = null;
			const targetWindow = handle.ownerDocument.defaultView ?? window;
			const windows = targetWindow === window ? [window] : [window, targetWindow];
			const coordsFor = (current: PointerEvent): {x: number; y: number} | null =>
				resolveDragEventPoint(current, targetWindow, window, handle.ownerDocument, point, pagePoint);
			const applyMove = (x: number, y: number): void => {
				if(!Number.isFinite(x) || !Number.isFinite(y))return;
				const speed = Number.isFinite(mouseSettings.speed) && mouseSettings.speed > 0 ? mouseSettings.speed : 1;
				const dx = x - startX;
				const dy = y - startY;
				if(!moved){
					if(Math.hypot(dx, dy) <= 3)return;
					moved = true;
					if(!shieldMounted){
						shieldMounted = true;
						document.body.append(shield);
					}
					if(xfwmOption('/general/box_move')){
						box = outline();
						moving = box;
					}
					element.classList.add('vo-xfwm-moving');
				}
				// restore_on_move: a maximized or tiled window gets its size back
				// under the pointer once it starts moving
				if(maximized || tiled){
					const beforeWidth = dragWidth;
					if(maximized)toggleMaximize();
					else{
						const bounds = untile();
						if(bounds)positionInsideDesktop(element, bounds.width, bounds.height, startLeft, startTop, true);
					}
					dragWidth = readLayoutPx(element, 'width', element.offsetWidth) || dragWidth;
					dragHeight = readLayoutPx(element, 'height', element.offsetHeight) || dragHeight;
					dragViewportW = window.innerWidth;
					dragViewportH = window.innerHeight;
					dragWorkarea = effectiveWorkarea();
					dragArea = workareaRectFrom(dragWorkarea, dragViewportW, dragViewportH);
					dragOthers = otherWindowRects(element);
					const restored = computeRestoreDragOrigin({
						startX,
						startY,
						currentX: x,
						currentY: y,
						startLeft,
						startTop,
						beforeWidth,
						afterWidth: dragWidth,
						afterHeight: dragHeight,
						speed,
					});
					startLeft = restored.startLeft;
					startTop = restored.startTop;
					previous = {x: Math.round(restored.anchorX), y: Math.round(restored.anchorY), width: dragWidth, height: dragHeight};
					if(box)Object.assign(box.style, {width: element.style.width, height: element.style.height});
				}
				let nextX = startLeft + dx * speed;
				let nextY = startTop + dy * speed;
				const snapped = xfwmSnap({x: nextX, y: nextY, width: dragWidth, height: dragHeight}, previous, dragArea, dragOthers);
				nextX = Math.min(Math.max(snapped.x, dragArea.x), Math.max(dragArea.x, dragArea.x + dragArea.width - dragWidth));
				nextY = Math.min(Math.max(snapped.y, dragArea.y), Math.max(dragArea.y, dragArea.y + dragArea.height - dragHeight));
				// Write left/top directly with zero layout reads and without altering window dimensions.
				moving.style.left = `${Math.round(nextX)}px`;
				moving.style.top = `${Math.round(nextY)}px`;
				previous = {x: Math.round(nextX), y: Math.round(nextY), width: dragWidth, height: dragHeight};
				pendingTile = xfwmMoveTile(x, y);
				const nextHint = pendingTile ?? '';
				if((moving.dataset.xfwmTileHint ?? '') !== nextHint)moving.dataset.xfwmTileHint = nextHint;
				edgeWrap(x, element);
			};
			const flushMove = (): void => {
				if(rafId){
					cancelAnimationFrame(rafId);
					rafId = 0;
				}
				if(!pendingCoords)return;
				const {x, y} = pendingCoords;
				pendingCoords = null;
				applyMove(x, y);
			};
			const onMove = (current: PointerEvent) => {
				if(stopped || current.pointerId !== event.pointerId)return;
				if(isDragButtonReleased(current, event.button)){
					flushMove();
					stop();
					return;
				}
				const nextCoords = coordsFor(current);
				if(!nextCoords)return;
				pendingCoords = nextCoords;
				if(!rafId){
					rafId = requestAnimationFrame(() => {
						rafId = 0;
						if(stopped || !pendingCoords)return;
						const {x, y} = pendingCoords;
						pendingCoords = null;
						applyMove(x, y);
					});
				}
			};
			const onCancel = (current: PointerEvent) => {
				if(stopped || current.pointerId !== event.pointerId)return;
				stop();
			};
			const onUp = (current: PointerEvent) => {
				if(stopped || current.pointerId !== event.pointerId)return;
				const nextCoords = coordsFor(current);
				if(nextCoords)pendingCoords = nextCoords;
				flushMove();
				stop();
			};
			const onBlur = () => {
				flushMove();
				stop();
			};
			const onLostCapture = (current: PointerEvent) => {
				if(stopped || current.pointerId !== event.pointerId)return;
				flushMove();
				stop();
			};
			const onMouseUp = () => {
				if(stopped)return;
				flushMove();
				stop();
			};
			const onVisibilityChange = () => {
				if(document.hidden && !stopped){
					flushMove();
					stop();
				}
			};
			const stop = () => {
				if(stopped)return;
				stopped = true;
				if(activePointerOpStop === stop)activePointerOpStop = null;
				if(activeWindowOpStop === stop)activeWindowOpStop = null;
				if(rafId){
					cancelAnimationFrame(rafId);
					rafId = 0;
				}
				pendingCoords = null;
				for(const w of windows){
					w.removeEventListener('pointermove', onMove, true);
					w.removeEventListener('pointerup', onUp, true);
					w.removeEventListener('pointercancel', onCancel, true);
					w.removeEventListener('mouseup', onMouseUp, true);
					w.removeEventListener('blur', onBlur);
				}
				handle.removeEventListener('lostpointercapture', onLostCapture);
				document.removeEventListener('visibilitychange', onVisibilityChange);
				try { if(handle.hasPointerCapture(event.pointerId))handle.releasePointerCapture(event.pointerId); } catch { /* already released */ }
				if(shieldMounted)shield.remove();
				shield.remove();
				element.classList.remove('vo-xfwm-moving');
				document.body.classList.remove('vo-dragging');
				if(box){
					const boxLeft = readLayoutPx(box, 'left', box.offsetLeft);
					const boxTop = readLayoutPx(box, 'top', box.offsetTop);
					const clampedLeft = Math.min(Math.max(boxLeft, dragArea.x), Math.max(dragArea.x, dragArea.x + dragArea.width - dragWidth));
					const clampedTop = Math.min(Math.max(boxTop, dragArea.y), Math.max(dragArea.y, dragArea.y + dragArea.height - dragHeight));
					element.style.left = `${Math.round(clampedLeft)}px`;
					element.style.top = `${Math.round(clampedTop)}px`;
					box.remove();
				}
				delete element.dataset.xfwmTileHint;
				if(pendingTile === 'maximize'){
					if(!maximized)toggleMaximize();
				}else if(pendingTile)tile(pendingTile);
			};
			activePointerOpStop = stop;
			activeWindowOpStop = stop;
			for(const w of windows){
				w.addEventListener('pointermove', onMove, true);
				w.addEventListener('pointerup', onUp, true);
				w.addEventListener('pointercancel', onCancel, true);
				w.addEventListener('mouseup', onMouseUp, true);
				w.addEventListener('blur', onBlur);
			}
			handle.addEventListener('lostpointercapture', onLostCapture);
			document.addEventListener('visibilitychange', onVisibilityChange);
			if(firstMotion)onMove(firstMotion);
		};
		const startResize = (event: PointerEvent, handle: HTMLElement, edge: ResizeEdge, point: PointerPoint = pagePoint): void => {
			if(closed || spec.resizable === false || maximized || element.classList.contains('vo-xfwm-fullscreen'))return;
			const startPoint = point(event);
			if(!Number.isFinite(startPoint.x) || !Number.isFinite(startPoint.y))return;
			activePointerOpStop?.();
			focus(true, frameFocusEnabled);
			const {x: startX, y: startY} = startPoint;
			const left = readLayoutPx(element, 'left', element.offsetLeft);
			const top = readLayoutPx(element, 'top', element.offsetTop);
			const width = readLayoutPx(element, 'width', element.offsetWidth);
			const height = readLayoutPx(element, 'height', element.offsetHeight);
			const resizeExtents = frameExtents();
			const resizeWorkarea = effectiveWorkarea();
			const resizeViewportW = window.innerWidth;
			const resizeViewportH = window.innerHeight;
			const minResizeWidth = spec.minWidth ?? 220;
			const minResizeHeight = (spec.minHeight ?? 100) + 20;
			// Capture on handle (the actual pointerdown target); keep shield mounted
			// on document.body to block iframes from stealing pointer events and to
			// maintain the resize cursor across the viewport.
			try { handle.setPointerCapture(event.pointerId); } catch { /* synthetic or detached */ }
			const shield = create('div', 'vo-resize-shield');
			shield.style.cursor = resizeCursorFor(edge);
			document.body.append(shield);
			const box = xfwmOption('/general/box_resize') ? outline() : null;
			const sizing = box ?? element;
			element.classList.add('vo-xfwm-resizing');
			document.body.classList.add('vo-resizing');
			let stopped = false;
			let rafId = 0;
			let pendingCoords: {x: number; y: number} | null = null;
			const targetWindow = handle.ownerDocument.defaultView ?? window;
			const windows = targetWindow === window ? [window] : [window, targetWindow];
			const coordsFor = (current: PointerEvent): {x: number; y: number} | null =>
				resolveDragEventPoint(current, targetWindow, window, handle.ownerDocument, point, pagePoint);
			const fromLeft = edge.includes('left');
			const fromRight = edge.includes('right');
			const fromBottom = edge.includes('bottom');
			const fromTop = edge.includes('top');
			const applyResize = (x: number, y: number): void => {
				if(maximized || !Number.isFinite(x) || !Number.isFinite(y))return;
				const next = computeDesktopResizeBounds({
					edge,
					left,
					top,
					width,
					height,
					dx: x - startX,
					dy: y - startY,
					minWidth: minResizeWidth,
					minHeight: minResizeHeight,
					workarea: resizeWorkarea,
					viewportWidth: resizeViewportW,
					viewportHeight: resizeViewportH,
					constrainWidth: geometryHints
						? (desired, maxAllowed) => constrainWidth(desired, maxAllowed, resizeExtents.width)
						: undefined,
					constrainHeight: geometryHints
						? (desired, maxAllowed) => constrainHeight(desired, maxAllowed, resizeExtents.height)
						: undefined,
				});
				// Apply pinned resize bounds directly so positionInsideDesktop cannot
				// independently re-clamp left/top and shift the opposite anchor corner.
				sizing.style.width = `${next.width}px`;
				sizing.style.height = `${next.height}px`;
				sizing.style.left = `${next.left}px`;
				sizing.style.top = `${next.top}px`;
			};
			const flushResize = (): void => {
				if(rafId){
					cancelAnimationFrame(rafId);
					rafId = 0;
				}
				if(!pendingCoords)return;
				const {x, y} = pendingCoords;
				pendingCoords = null;
				applyResize(x, y);
			};
			const onMove = (current: PointerEvent) => {
				if(stopped || current.pointerId !== event.pointerId)return;
				if(isDragButtonReleased(current, event.button)){
					flushResize();
					stop();
					return;
				}
				if(maximized){
					stop();
					return;
				}
				const nextCoords = coordsFor(current);
				if(!nextCoords)return;
				pendingCoords = nextCoords;
				if(!rafId){
					rafId = requestAnimationFrame(() => {
						rafId = 0;
						if(stopped || !pendingCoords)return;
						const {x, y} = pendingCoords;
						pendingCoords = null;
						applyResize(x, y);
					});
				}
			};
			const onUp = (current: PointerEvent) => {
				if(stopped || current.pointerId !== event.pointerId)return;
				const nextCoords = coordsFor(current);
				if(nextCoords)pendingCoords = nextCoords;
				flushResize();
				stop();
			};
			const onCancel = (current: PointerEvent) => {
				if(stopped || current.pointerId !== event.pointerId)return;
				stop();
			};
			const onBlur = () => {
				flushResize();
				stop();
			};
			const onLostCapture = (current: PointerEvent) => {
				if(stopped || current.pointerId !== event.pointerId)return;
				flushResize();
				stop();
			};
			const onMouseUp = () => {
				if(stopped)return;
				flushResize();
				stop();
			};
			const onVisibilityChange = () => {
				if(document.hidden && !stopped){
					flushResize();
					stop();
				}
			};
			const stop = () => {
				if(stopped)return;
				stopped = true;
				if(activePointerOpStop === stop)activePointerOpStop = null;
				if(activeWindowOpStop === stop)activeWindowOpStop = null;
				if(rafId){
					cancelAnimationFrame(rafId);
					rafId = 0;
				}
				pendingCoords = null;
				for(const w of windows){
					w.removeEventListener('pointermove', onMove, true);
					w.removeEventListener('pointerup', onUp, true);
					w.removeEventListener('pointercancel', onCancel, true);
					w.removeEventListener('mouseup', onMouseUp, true);
					w.removeEventListener('blur', onBlur);
				}
				handle.removeEventListener('lostpointercapture', onLostCapture);
				document.removeEventListener('visibilitychange', onVisibilityChange);
				try { if(handle.hasPointerCapture(event.pointerId))handle.releasePointerCapture(event.pointerId); } catch { /* already released */ }
				shield.remove();
				element.classList.remove('vo-xfwm-resizing');
				document.body.classList.remove('vo-resizing');
				if(box){
					// Apply the pinned outline bounds directly without re-clamping via positionInsideDesktop,
					// so dragging left/top edges preserves the opposite anchor corner.
					element.style.width = box.style.width;
					element.style.height = box.style.height;
					element.style.left = box.style.left;
					element.style.top = box.style.top;
					box.remove();
				}
			};
			activePointerOpStop = stop;
			activeWindowOpStop = stop;
			for(const w of windows){
				w.addEventListener('pointermove', onMove, true);
				w.addEventListener('pointerup', onUp, true);
				w.addEventListener('pointercancel', onCancel, true);
				w.addEventListener('mouseup', onMouseUp, true);
				w.addEventListener('blur', onBlur);
			}
			handle.addEventListener('lostpointercapture', onLostCapture);
			document.addEventListener('visibilitychange', onVisibilityChange);
		};
		const bindDrag = (handle: HTMLElement): (() => void) => {
			const move = (event: PointerEvent) => {
				if(event.button !== 0 || closed)return;
				if(!titlebarTarget(event.target))return;
				event.preventDefault();
				startMove(event, handle);
			};
			handle.addEventListener('pointerdown', move);
			const cleanup = () => handle.removeEventListener('pointerdown', move);
			dragCleanups.push(cleanup);
			return cleanup;
		};
		const win: DesktopWindow = {
			element,
			content,
			controls,
			focus,
			minimize,
			toggleMaximize,
			isMaximized: () => maximized,
			isFocused: () => !closed && !minimized && element.classList.contains('vo-active'),
			onStateChange(listener) {
				if(closed)return () => {};
				stateListeners.add(listener);
				lastEmittedMaximized = maximized;
				lastEmittedFocused = !closed && !minimized && element.classList.contains('vo-active');
				return () => { stateListeners.delete(listener); };
			},
			toggleFullscreen: () => toggleFullscreen(),
			isFullscreen: () => element.classList.contains('vo-xfwm-fullscreen'),
			bindDrag,
			beginMoveResize: (mode) => moveResize(mode),
			setKeepAbove: (above) => setAbove(above),
			isKeepAbove: () => alwaysOnTop,
			bindTitlebar: handle => bindTitlebar(handle),
			close,
			setTitle(value) {
				title.textContent = value;
				nativeShellChanged();
				if(dockHandle)dockHandle.title = value;
				element.setAttribute('aria-label', value);
				closeButton.title = `Close ${value}`;
				closeButton.setAttribute('aria-label', `Close ${value}`);
				if(dockHandle)docklike?.refreshWindow(dockHandle);
			},
			setIcon(value) {
				explicitIcon = true;
				titleIcon.src = iconUrl(value);
				nativeShellChanged();
				if(dockHandle){
					dockHandle.icon = titleIcon.src;
					docklike?.refreshWindow(dockHandle);
				}
			},
			setAppId(value, identity) {
				element.dataset.appId = value;
				if (!extendedIdentity) {
					nativeShellChanged();
					if(dockHandle){dockHandle.appId = value;docklike?.refreshWindow(dockHandle);}
					return;
				}
				appIdentity = identity ?? {};
				launchId = windowDesktopId(value);
				if(dockHandle)dockHandle.appId = value;
				refreshApplication();
			},
			setGeometryHints,
			attachClientPaint(semanticRoot) {
				if(closed)throw Error('Cannot attach client paint to a closed window');
				clientPaint?.dispose();
				clientPaint = attachClientPaint(content,semanticRoot);
				return clientPaint;
			},
			setSize(width, height, options) {
				if(maximized || closed || isWindowInteractivelyMovingOrResizing(element))return;
				width = constrainWidth(width);
				height = constrainHeight(height);
				// GTK's initial configure can include an explicit client position
				// (PPosition), including CENTER and CENTER_ON_PARENT requests.
				// Honor it before smart placement, using the actual decoration
				// insets rather than a guessed titlebar height.
				const position = options?.initial ? options.clientPosition : undefined;
				const at = position && Number.isFinite(position.x) && Number.isFinite(position.y)
					? (() => {
						const frame = element.getBoundingClientRect();
						const client = content.getBoundingClientRect();
						const layer = windowsLayer.getBoundingClientRect();
						return {x: position.x - (client.left - frame.left) - layer.left,
							y: position.y - (client.top - frame.top) - layer.top};
					})()
					: options?.initial && spec.x == null && spec.y == null
						? placeInitial(width, height)
						: {x: readLayoutPx(element, 'left', element.offsetLeft), y: readLayoutPx(element, 'top', element.offsetTop)};
				positionInsideDesktop(element, width, height, at.x, at.y, true);
			},
			setBounds(left, top, width, height) {
				if(maximized || closed || isWindowInteractivelyMovingOrResizing(element))return;
				const currentWidth = readLayoutPx(element, 'width', element.offsetWidth);
				const currentHeight = readLayoutPx(element, 'height', element.offsetHeight);
				if(width !== currentWidth)width = constrainWidth(width);
				if(height !== currentHeight)height = constrainHeight(height);
				positionInsideDesktop(element, width, height, left, top, true);
				if(element.dataset.appId === 'vibebox-runtime' &&
					(readLayoutPx(element, 'width', element.offsetWidth) < width ||
						readLayoutPx(element, 'height', element.offsetHeight) < height)){
					element.dispatchEvent(new Event('vibeos:workarea-clamped'));
				}
			},
			moveBy(dx, dy) {
				if(maximized || closed || isWindowInteractivelyMovingOrResizing(element))return;
				if(!Number.isFinite(dx) || !Number.isFinite(dy))return;
				positionInsideDesktop(
					element,
					readLayoutPx(element, 'width', element.offsetWidth),
					readLayoutPx(element, 'height', element.offsetHeight),
					readLayoutPx(element, 'left', element.offsetLeft) + dx,
					readLayoutPx(element, 'top', element.offsetTop) + dy,
					true,
				);
			},
			setTransientFor(parent) {
				if(parent == null || parent.element === element){
					transientParents.delete(element);
					element.classList.remove('vo-transient-dialog');
					return;
				}
				transientParents.set(element, parent.element);
				// Match xfwm4 and Win32 WS_EX_TOOLWINDOW: transient non-resizable dialogs
				// and tool palettes (About, MessageDialog, Paint Fonts) show Close only,
				// hiding Minimize, Maximize, Shade, and Stick with display:none so custom
				// xfwm4 button layouts never leave a floating gap.
				if(spec.resizable === false || element.classList.contains('vo-win32-toolwindow')){
					element.classList.add('vo-transient-dialog');
					applyToolWindowButtons();
				}
				if(Number(element.style.zIndex) <= Number(parent.element.style.zIndex)){
					topWindow++;
					element.style.zIndex = String(stackBase(element) + topWindow);
				}
			},
			setModal(modal) {
				if(modal)modalWindows.add(element);
				else modalWindows.delete(element);
			},
		};
		// Match xfwm4: right-clicking a titlebar button activates its action instead of opening the window menu.
		const bindWindowButton = (button: HTMLButtonElement, action: () => void): void => {
			button.addEventListener('click', (event) => {
				event.stopPropagation();
				action();
			});
			button.addEventListener('contextmenu', (event) => {
				event.preventDefault();
				event.stopPropagation();
				action();
			});
		};
		bindWindowButton(minButton, minimize);
		bindWindowButton(maxButton, toggleMaximize);
		bindWindowButton(closeButton, close);
		bindWindowButton(shadeButton, toggleShade);
		bindWindowButton(stickButton, toggleStick);
		// the window menu's Always on Top and xfwm4's above_key share one setter
		const setAbove = (above: boolean): void => {
			if(alwaysOnTop === above)return;
			alwaysOnTop = above;
			element.classList.toggle('vo-always-on-top', alwaysOnTop);
			focus();
		};
		const toggleAbove = (): void => setAbove(!alwaysOnTop);
		const moveResize = (mode: 'move' | 'resize') => {
			if(closed)return;
			// xfwm4 moves a maximized window by restoring it first
			if(mode === 'move' && maximized)toggleMaximize();
			if(element.classList.contains('vo-shaded') && mode === 'resize')return;
			focus();
			const activeClass = mode === 'move' ? 'vo-xfwm-moving' : 'vo-xfwm-resizing';
			element.classList.add(activeClass);
			const menuWorkarea = effectiveWorkarea();
			const menuViewportW = window.innerWidth;
			const menuViewportH = window.innerHeight;
			const menuArea = workareaRectFrom(menuWorkarea, menuViewportW, menuViewportH);
			startMoveResize({
				element,
				bounds: () => ({left: readLayoutPx(element, 'left', element.offsetLeft), top: readLayoutPx(element, 'top', element.offsetTop), width: readLayoutPx(element, 'width', element.offsetWidth), height: readLayoutPx(element, 'height', element.offsetHeight)}),
				apply: ({left, top, width, height}) => {
					if (mode === 'resize') {
						const safeW = Math.min(Math.max(1, Math.round(width)), Math.max(1, menuArea.width));
						const safeH = Math.min(Math.max(1, Math.round(height)), Math.max(1, menuArea.height));
						const safeL = Math.min(Math.max(Math.round(left), menuArea.x), Math.max(menuArea.x, menuArea.x + menuArea.width - safeW));
						const safeT = Math.min(Math.max(Math.round(top), menuArea.y), Math.max(menuArea.y, menuArea.y + menuArea.height - safeH));
						element.style.width = `${safeW}px`;
						element.style.height = `${safeH}px`;
						element.style.left = `${safeL}px`;
						element.style.top = `${safeT}px`;
					} else {
						const safeL = Math.min(Math.max(Math.round(left), menuArea.x), Math.max(menuArea.x, menuArea.x + menuArea.width - width));
						const safeT = Math.min(Math.max(Math.round(top), menuArea.y), Math.max(menuArea.y, menuArea.y + menuArea.height - height));
						element.style.left = `${safeL}px`;
						element.style.top = `${safeT}px`;
					}
				},
				minWidth: spec.minWidth ?? 220,
				minHeight: (spec.minHeight ?? 100) + 20,
				constrainWidth: geometryHints ? width => constrainWidth(width) : undefined,
				constrainHeight: geometryHints ? height => constrainHeight(height) : undefined,
				widthInc: geometryHints?.widthInc,
				heightInc: geometryHints?.heightInc,
				finish: () => {
					element.classList.remove(activeClass);
					focus();
				},
			}, mode);
			if (!document.querySelector('.vo-moveresize-shield')) {
				element.classList.remove(activeClass);
			}
		};
		windowMenu = createWindowContextMenu({
			window: element,
			titlebar: () => replacementTitlebar ?? titlebar,
			focus, minimize, close, toggleMaximize, toggleShade, toggleStick,
			// events.c clientWithdrawAll (): every other window of the workspace, keeping this
			// window's transients, which follow it
			minimizeOthers: () => {
				const own = new Set(transientsOf(element));
				for(const [node, handle] of windowHandles)
					if(node !== element && !own.has(node) && onCurrentWorkspace(node))handle.minimize();
				focus();
			},
			isMaximized: () => maximized,
			isFullscreen: () => element.classList.contains('vo-xfwm-fullscreen'),
			toggleFullscreen: () => toggleFullscreen(),
			isResizable: () => spec.resizable !== false,
			isTransient: () => transientParents.has(element),
			isShaded: () => element.classList.contains('vo-shaded'),
			isSticky: () => element.classList.contains('vo-sticky'),
			isAlwaysOnTop: () => alwaysOnTop,
			setAlwaysOnTop: setAbove,
			// xfwm4 (clientSetWorkspace ()) sends the window away and the view stays: the window
			// gives up the activation first, or src/dom/workspaces.ts would follow it there
			moveToWorkspace: (index) => {
				const workspaces = getWorkspaces();
				if(!workspaces || closed)return;
				element.classList.remove('vo-active');
				workspaces.moveTo(element, index);
				const remaining = [...windowsLayer.querySelectorAll<HTMLElement>('.vo-window')]
					.filter(node => node !== element && onCurrentWorkspace(node));
				remaining.sort((a, b) => Number(a.style.zIndex) - Number(b.style.zIndex));
				remaining.at(-1)?.classList.add('vo-active');
				docklike?.refreshAll();
			},
			move: () => moveResize('move'),
			resize: () => moveResize('resize'),
		});
		// a press on the frame always raises (frameButtonPress ()); one in the
		// window raises with raise_on_click, and with a button other than the
		// first only with raise_with_any_button (clientButtonPress ())
		element.addEventListener('pointerdown', (event) => {
			const onFrame = isFrameTarget(event.target);
			const raise = onFrame || (xfwmOption('/general/raise_on_click') && (event.button === 0 || xfwmOption('/general/raise_with_any_button')));
			pointerActivation = !frameFocusEnabled || !onFrame;
			try { focus(raise, frameFocusEnabled && onFrame); } finally { pointerActivation = false; }
		});
		// Prevent only the decoration's browser-default focus action.
		// Client presses still use their natural browser focus.
		if(frameFocusEnabled)element.addEventListener('mousedown', (event) => {
			if(isFrameTarget(event.target))event.preventDefault();
		});
		// focus follows the pointer without click_to_focus, after focus_delay
		// (clientEnterNotify (), the focus timeout in events.c)
		let enterTimer = 0;
		element.addEventListener('pointerenter', () => {
			window.clearTimeout(enterTimer);
			if(xfwmOption('/general/click_to_focus') || closed || minimized)return;
			enterTimer = window.setTimeout(() => {
				if(!closed && !minimized && element.matches(':hover') && !element.classList.contains('vo-active'))focus(false);
			}, Math.max(5, Math.min(2000, xfwmOption('/general/focus_delay'))));
		});
		element.addEventListener('pointerleave', () => window.clearTimeout(enterTimer));
		// easy_click grabs the press before the client (including Broadway's
		// compatibility mousedown) sees it. A child document needs its own
		// capture listener and coordinates translated to the desktop.
		const easyDown = (event: PointerEvent, handle: HTMLElement, point: PointerPoint): void => {
			if(closed || !easyClickHeld(event) || element.classList.contains('vo-xfwm-fullscreen'))return;
			if(event.button !== 0 && (event.button !== 2 || spec.resizable === false || maximized))return;
			if(event.button === 0 && maximized && !xfwmOption('/general/restore_on_move'))return;
			event.preventDefault();
			event.stopImmediatePropagation();
			if(event.button === 0)startMove(event, handle, point);
			else{
				const rect = element.getBoundingClientRect();
				const {x, y} = point(event);
				startResize(event, handle, easyResizeEdge(rect.width, rect.height, x - rect.left, y - rect.top), point);
			}
		};
		element.addEventListener('pointerdown', event => easyDown(event, element, pagePoint), true);
		element.addEventListener('contextmenu', (event) => {
			if(easyClickHeld(event)){
				event.preventDefault();
				event.stopImmediatePropagation();
			}
		}, true);
		dragCleanups.push(watchXfwmFrameInput(content, easyDown));
		// keyboard focus entering an inactive window activates and raises it. A click already
		// activated the window on pointerdown, honoring raise_on_click, so it is left alone.
		element.addEventListener('focusin', (event) => {
			if(event.target instanceof HTMLElement && event.target !== element && (!frameFocusEnabled || !isFrameTarget(event.target)))lastFocused = event.target;
			// an app focusing its own input while it opens must not take focus that
			// focus_new kept on the active window, so keyboard focus goes back there.
			if(unfocusedSince){
				const previous = unfocusedSince;
				if(previous instanceof HTMLElement && previous.isConnected && !element.contains(previous))previous.focus({preventScroll: true});
				else (document.activeElement as HTMLElement | null)?.blur();
				return;
			}
			if(!minimized && !element.hidden && !element.classList.contains('vo-active'))focus();
		});
		const shade = (on: boolean): void => {
			if(element.classList.contains('vo-shaded') !== on)toggleShade();
		};
		// fill_window_key and double_click_action "fill" (clientFill ()): the
		// window grows until it meets another window or the work area edge
		const fill = (axis: 'both' | 'horiz' | 'vert'): void => {
			if(closed || maximized)return;
			if(element.classList.contains('vo-shaded'))toggleShade();
			const area = workareaRect();
			const me = elementRect(element);
			let left = area.x, right = area.x + area.width, top = area.y, bottom = area.y + area.height;
			for(const other of otherWindowRects(element)){
				if(axis !== 'vert' && other.y < me.y + me.height && other.y + other.height > me.y){
					if(other.x + other.width <= me.x)left = Math.max(left, other.x + other.width);
					if(other.x >= me.x + me.width)right = Math.min(right, other.x);
				}
				if(axis !== 'horiz' && other.x < me.x + me.width && other.x + other.width > me.x){
					if(other.y + other.height <= me.y)top = Math.max(top, other.y + other.height);
					if(other.y >= me.y + me.height)bottom = Math.min(bottom, other.y);
				}
			}
			const x = axis === 'vert' ? me.x : left;
			const y = axis === 'horiz' ? me.y : top;
			positionInsideDesktop(element, axis === 'vert' ? me.width : right - left, axis === 'horiz' ? me.height : bottom - top, x, y, true);
		};
		// maximize_horiz_key and maximize_vert_key: one direction only
		let axisRestore: Bounds | null = null;
		const maximizeAxis = (axis: 'horiz' | 'vert'): void => {
			if(closed || maximized)return;
			if(element.dataset.xfwmMaximized === axis && axisRestore){
				positionInsideDesktop(element, axisRestore.width, axisRestore.height, axisRestore.left, axisRestore.top, true);
				axisRestore = null;
				delete element.dataset.xfwmMaximized;
				return;
			}
			axisRestore = saveBounds();
			element.dataset.xfwmMaximized = axis;
			const area = workareaRect();
			if(axis === 'horiz')positionInsideDesktop(element, area.width, element.offsetHeight, area.x, element.offsetTop, true);
			else positionInsideDesktop(element, element.offsetWidth, area.height, element.offsetLeft, area.y, true);
		};
		// fullscreen_key: the whole viewport, above the panels, without a frame
		let fullscreenRestore: Bounds | null = null;
		const toggleFullscreen = (): void => {
			if(closed)return;
			if(fullscreenRestore || element.classList.contains('vo-xfwm-fullscreen')){
				element.classList.remove('vo-xfwm-fullscreen');
				const bounds = fullscreenRestore;
				fullscreenRestore = null;
				if(maximized)fillWorkarea(element);
				else if(bounds)positionInsideDesktop(element, bounds.width, bounds.height, bounds.left, bounds.top, true);
				wmHostChanged();
				return;
			}
			fullscreenRestore = saveBounds();
			element.classList.add('vo-xfwm-fullscreen');
			Object.assign(element.style, {left: '0px', top: '0px', width: window.innerWidth + 'px', height: window.innerHeight + 'px'});
			focus();
			wmHostChanged();
		};
		const raiseWindow = (): void => {
			topWindow++;
			element.style.zIndex = String(stackBase(element) + topWindow);
			raiseTransients(element);
		};
		const lowerWindow = (): void => {
			const others = [...windowsLayer.querySelectorAll<HTMLElement>(':scope > .vo-window')]
				.filter(node => node !== element && stackBase(node) === stackBase(element)).map(node => Number(node.style.zIndex) - stackBase(node));
			if(!others.length)return;
			element.style.zIndex = String(stackBase(element) + Math.min(...others) - 1);
		};
		xfwmWindowOps.set(element, {
			tile, toggleShade, shade, toggleStick, toggleAbove, toggleFullscreen, maximizeAxis, fill,
			raise: raiseWindow, lower: lowerWindow,
			// the window menu's Move and Resize (windowMoveResize.ts) and its keyboard popup
			moveResize, openMenu: () => windowMenu?.popupFromKeyboard(),
		});
		// events.c button1Action/titleButton: one frame input binding, including
		// replacement titlebars. Pointer capture retargets clicks to the handle,
		// so classify presses rather than relying on a descendant dblclick.
		let userOpacity = 1;
		const bindTitlebar = (handle: HTMLElement): (() => void) => {
			if(handle !== titlebar){
				replacementTitlebar = handle;
				element.dataset.xfwmReplacementTitlebar = 'true';
			}
			let lastTitlePress = {time: -Infinity, x: 0, y: 0};
			let leftPointer: number | null = null;
			let rightPress: PointerEvent | null = null;
			let rightDragging = false;
			const resetClick = () => { lastTitlePress = {time: -Infinity, x: 0, y: 0}; };
			const far = (event: PointerEvent, x: number, y: number) =>
				Math.hypot(event.clientX - x, event.clientY - y) > xfwmOption('/general/double_click_distance');
			const down = (event: PointerEvent): void => {
				if(closed || easyClickHeld(event) || !titlebarTarget(event.target)){
					resetClick();
					return;
				}
				if(event.button === 1){
					resetClick();
					event.preventDefault();
					event.stopImmediatePropagation();
					lowerWindow();
					return;
				}
				if(event.button === 2){
					resetClick();
					event.preventDefault();
					event.stopImmediatePropagation();
					rightPress = event;
					rightDragging = false;
					try { handle.setPointerCapture(event.pointerId); } catch { /* synthetic or detached */ }
					return;
				}
				if(event.button !== 0)return;
				const near = !far(event, lastTitlePress.x, lastTitlePress.y);
				if(event.timeStamp - lastTitlePress.time <= xfwmOption('/general/double_click_time') && near){
					resetClick();
					leftPointer = null;
					event.stopImmediatePropagation();
					if(frameFocusEnabled)focus(true, true);
					else{
						pointerActivation = true;
						try { focus(); } finally { pointerActivation = false; }
					}
					switch(xfwmOption('/general/double_click_action')){
						case 'maximize': toggleMaximize(); break;
						case 'shade': toggleShade(); break;
						case 'hide': minimize(); break;
						case 'fill': fill('both'); break;
						case 'above': toggleAbove(); break;
						case 'none': break;
					}
					return;
				}
				lastTitlePress = {time: event.timeStamp, x: event.clientX, y: event.clientY};
				leftPointer = event.pointerId;
			};
			const motion = (event: PointerEvent): void => {
				if(leftPointer === event.pointerId && far(event, lastTitlePress.x, lastTitlePress.y))resetClick();
				if(rightPress?.pointerId === event.pointerId && !rightDragging && far(event, rightPress.clientX, rightPress.clientY)){
					rightDragging = true;
					startMove(rightPress, handle, pagePoint, event);
				}
			};
			const up = (event: PointerEvent): void => {
				if(leftPointer === event.pointerId)leftPointer = null;
				if(rightPress?.pointerId !== event.pointerId)return;
				const click = !rightDragging;
				rightPress = null;
				rightDragging = false;
				if(click){
					focus(xfwmOption('/general/raise_on_click'), frameFocusEnabled);
					windowMenu?.popupFromPointer(event.clientX, event.clientY);
				}
			};
			const cancel = (event: PointerEvent): void => {
				if(leftPointer === event.pointerId){ leftPointer = null; resetClick(); }
				if(rightPress?.pointerId === event.pointerId){ rightPress = null; rightDragging = false; }
			};
			const context = (event: MouseEvent): void => {
				if(!titlebarTarget(event.target))return;
				event.preventDefault();
				event.stopPropagation();
				// Native right clicks are classified on release (or become a drag).
				// The theme menu icon dispatches a synthetic contextmenu below itself.
				if(!event.isTrusted || event.button === 0)windowMenu?.popupFromPointer(event.clientX, event.clientY);
			};
			const aux = (event: MouseEvent): void => {
				if(titlebarTarget(event.target))event.preventDefault();
			};
			const wheel = (event: WheelEvent): void => {
				if(easyClickHeld(event) || !titlebarTarget(event.target))return;
				if(event.deltaX !== 0 && Math.abs(event.deltaX) > Math.abs(event.deltaY)){
					if(!xfwmOption('/general/horiz_scroll_opacity') || !xfwmOption('/general/use_compositing'))return;
					event.preventDefault();
					userOpacity = Math.max(0.1, Math.min(1, userOpacity + (event.deltaX > 0 ? 0.05 : -0.05)));
					element.style.setProperty('--xfwm-user-opacity', String(userOpacity));
					return;
				}
				if(event.deltaY === 0 || !xfwmOption('/general/mousewheel_rollup'))return;
				event.preventDefault();
				shade(event.deltaY < 0);
			};
			handle.addEventListener('pointerdown', down);
			const stopDrag = bindDrag(handle);
			handle.addEventListener('pointermove', motion);
			handle.addEventListener('pointerup', up);
			handle.addEventListener('pointercancel', cancel);
			handle.addEventListener('lostpointercapture', cancel);
			handle.addEventListener('contextmenu', context);
			handle.addEventListener('auxclick', aux);
			handle.addEventListener('wheel', wheel, {passive: false});
			const cleanup = () => {
				stopDrag();
				handle.removeEventListener('pointerdown', down);
				handle.removeEventListener('pointermove', motion);
				handle.removeEventListener('pointerup', up);
				handle.removeEventListener('pointercancel', cancel);
				handle.removeEventListener('lostpointercapture', cancel);
				handle.removeEventListener('contextmenu', context);
				handle.removeEventListener('auxclick', aux);
				handle.removeEventListener('wheel', wheel);
				if(replacementTitlebar === handle){
					if(!closed && element.classList.contains('vo-shaded'))toggleShade();
					replacementTitlebar = null;
					delete element.dataset.xfwmReplacementTitlebar;
				}
			};
			dragCleanups.push(cleanup);
			return cleanup;
		};
		bindTitlebar(titlebar);

		if(spec.resizable !== false)for(const edge of ['left', 'right', 'bottom', 'bottom-left', 'bottom-right', 'top', 'top-left', 'top-right'] as const) {
			const handle = create('div', `vo-resize vo-resize-${edge}`);
			handle.setAttribute('aria-hidden', 'true');
			element.append(handle);
			handle.addEventListener('pointerdown', (event) => {
				if(event.button !== 0)return;
				event.preventDefault();
				event.stopPropagation();
				startResize(event, handle, edge);
			});
		}
		// prevent_focus_stealing: a window that opens more than a second
		// after the last key or button press (no user action asked for it, the
		// closest a page gets to _NET_WM_USER_TIME) does not take the focus
		const stealing = xfwmOption('/general/prevent_focus_stealing') && performance.now() - lastUserInput() > 1000;
		if((xfwmOption('/general/focus_new') && !stealing) ||
			!windowsLayer.querySelector('.vo-window.vo-active'))focus();
		else unfocusedSince = document.activeElement ?? document.body;
		try { onDestroy = spec.render(win); } catch(error) {
			const message = create('pre', 'vo-window-error', String(error));
			content.append(message);
			console.error(error);
		}
		if(!closed){
			const pending=new Set<HTMLImageElement>();
			for(const img of element.querySelectorAll('img')){
				const src=img.getAttribute('src');
				// Only gate initial window reveal on vGTK layout images or the titlebar icon;
				// do not hide the entire window waiting on dozens of uncached content list icons (e.g. vibeBox Manager).
				if(img.dataset.vgtkImagePending==='1'||img.dataset.vgtkForceSize==='pending'||(img===titleIcon&&src&&!img.complete))pending.add(img);
			}
			if(pending.size){
				element.classList.add('vo-window-loading');
				const revealIfReady=()=>{if(!closed&&element.isConnected&&pending.size===0&&!element.dataset.vgtkRevealLock)element.classList.remove('vo-window-loading');};
				const waitImg=(img:HTMLImageElement)=>new Promise<void>(resolve=>{
					if(!img.isConnected||closed){resolve();return;}
					const finish=()=>{img.removeEventListener('load',finish);img.removeEventListener('error',finish);resolve();};
					if(!img.complete){img.addEventListener('load',finish,{once:true});img.addEventListener('error',finish,{once:true});}
					else if(img.naturalWidth>0&&typeof img.decode==='function')void img.decode().then(finish,finish);
					else finish();
				});
				const timer=window.setTimeout(()=>{pending.clear();if(!element.dataset.vgtkRevealLock)element.classList.remove('vo-window-loading');},1000);
				void Promise.all([...pending].map(waitImg)).then(()=>{
					window.clearTimeout(timer);
					pending.clear();
					revealIfReady();
				});
			}
			windowHandles.set(element, win);
			restoreWindows.set(element, restoreVisibility);
			dockHandle = {
				id: element.dataset.windowId!,
				appId: spec.appId ?? 'window:' + spec.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
				title: title.textContent || spec.title,
				icon: titleIcon.src,
				element,
				focus,
				minimize,
				isMinimized: () => minimized,
				isActive: () => !minimized && element.classList.contains('vo-active'),
				close,
			};
			unregisterDock = docklike?.registerWindow(dockHandle) ?? (() => {});
			nativeShellChanged();
		}
		return win;
	};

	const openWebApp = (title: string, url: string, icon?: string, width = 850, height = 600): DesktopWindow => {
		// (vibeOS's own pages, '/appfiles/...', by the URL their frame loads: assetUrl)
		const absoluteUrl = new URL(assetUrl(url), location.origin).href;
		const id = webAppId(absoluteUrl);
		const launcher: SavedWebLauncher = {
			id, title, url: absoluteUrl, icon: iconUrl(icon ?? 'mimetypes/16/html.png'),
			width, height,
		};
		persistWebLauncher(launcher);
		docklike?.registerLauncher({
			id, title, icon: launcher.icon,
			launch: () => {openWebApp(title, url, icon, width, height);},
		});
		return openWindow({
			title,
			appId: id,
			icon: icon ?? 'mimetypes/16/html.png',
			width,
			height,
			render(win) {
				win.content.classList.add('vo-web-app');
				const external = /^https?:\/\//i.test(url) &&
					new URL(url, location.origin).origin !== location.origin;
				const iframe = create('iframe', 'vo-web-app-frame');
				iframe.title = title;
				iframe.referrerPolicy = 'no-referrer';
				iframe.allow = 'pointer-lock; autoplay; gamepad; fullscreen; clipboard-read; clipboard-write; accelerometer; gyroscope; xr-spatial-tracking; microphone; camera; display-capture; screen-wake-lock; encrypted-media; midi; usb; hid; serial; web-share';
				iframe.allowFullscreen = true;
				win.content.append(iframe);
				let closed = false;
				let detach = () => {};
				const readMetadata = () => {
					if(!external || closed)return;
					let doc: Document | null = null;
					try { doc = iframe.contentDocument; } catch { /* restricted page */ }
					if(!doc?.querySelector('title, meta[property="og:title"], link[rel="icon"]'))return;
					void inspectSite(url, doc).then(info => {
						if(closed)return;
						if(info.title)win.setTitle(info.title);
						// Only apply scraped site icon when no explicit app icon was supplied,
						// and verify it loads before replacing the window icon.
						if(!icon && info.icon){
							const probe = new Image();
							probe.onload = () => {
								if(!closed && probe.naturalWidth > 0)win.setIcon(info.icon);
							};
							probe.src = info.icon;
						}
						win.element.title = info.description;
					}).catch(() => {});
				};
				const onFrameLoad = () => {
					try {
						if(iframe.contentWindow)installPortalFileInputHooks(iframe.contentWindow);
					} catch {
						// Cross-origin frame cannot be hooked directly.
					}
					readMetadata();
				};
				iframe.addEventListener('load', onFrameLoad);
				if(external){
					const saved = cachedSiteInfo(url);
					if(saved){
						if(!icon && saved.icon)win.setIcon(saved.icon);
						win.element.title = saved.description;
					}
					void mountProxiedWebview(iframe, url, () => !closed).then(cleanup => {
						detach = cleanup;
						if(closed)cleanup();
						else readMetadata();
					}).catch(error => {
						if(!closed){
							iframe.hidden = true;
							win.content.append(browserErrorPage(url, String(error instanceof Error ? error.message : error)));
						}
					});
				}else{
					iframe.src = new URL(assetUrl(url), document.baseURI).href;
				}
				return () => {
					closed = true;
					detach();
					iframe.removeEventListener('load', onFrameLoad);
					iframe.remove();
				};
			},
		});
	};

	const resolveGuestFsSource = (presetKey?: string): ExplorerFsSource | null => {
		const norm = presetKey?.trim().toLowerCase() ?? '';
		const matchesPreset = (id: string, cfgPreset?: string): boolean => {
			if (!norm) return true;
			const idL = id.toLowerCase();
			const cfgL = (cfgPreset ?? '').toLowerCase();
			return (
				idL === norm ||
				idL === `vibedos-${norm}` ||
				cfgL === norm ||
				cfgL === `vibedos-${norm}` ||
				(norm === 'winxp' && (idL.includes('winxp') || cfgL.includes('winxp')))
			);
		};
		for (const [id, session] of activeVmSessions) {
			if (matchesPreset(id, session.config?.presetKey)) {
				const src = session.getGuestFsSource?.() ?? null;
				if (src) return src;
			}
		}
		const candidates = norm
			? [norm, `vibedos-${norm}`, 'vibedos-winxp', 'vibedos-winxp-x64']
			: ['vibedos-winxp', 'vibedos-winxp-x64'];
		for (const id of candidates) {
			const mount = getMountedVmDisk(id);
			if (mount) return createMountedDiskSource(mount);
		}
		return null;
	};

	const api: DesktopAPI = {
		openWindow,
		openWebApp,
		openBrowser: (url) => launchBrowser(api, url),
		openEmulator: (profile) => launchEmulator(api, profile),
		openAppManager: () => openAppManager(api),
		openApp: (appId) => openVibeosApp(appId),
		installWebApp: async (url, kind, doc) => { await installSite(url, kind, doc); },
		changeWallpaper,
		getWallpaper: () => savedWallpaper,
		getGuestFsSource: resolveGuestFsSource,
		panel: {
			listItems: () => docklike?.listItems() ?? [],
			pin: (id, value) => {docklike?.pin(id, value);},
			move: (id, direction) => {docklike?.move(id, direction);},
			plugins: {
				list: () => panelPlugins?.list() ?? [],
				add: type => {
					const first = panelPlugins?.panels()[0];
					if(first !== undefined)panelPlugins?.addPlugin(first, type);
				},
				remove: id => {panelPlugins?.removePlugin(legacyPluginId(id));},
				move: (id,direction) => {panelPlugins?.movePlugin(legacyPluginId(id), direction === 'left' ? -1 : 1);},
			},
		},
	};
	activeDesktopApi = api;
	(globalThis as Record<string, unknown>).__vibeosOpenIconChooser = (initialIcon?: string) =>
		openXfceIconChooser({ api, initialIcon });
	registerPortalGuestFs(portalGuestFs);
	registerPortalDesktopApi(api);
	setPythonGuiHost(api);
	setQemuCliDesktopApi(api);
	installPortalFileInputHooks(window);

	if(!nativeEnabled)root.dataset.nativeShell = 'legacy';
	const nativeShellListeners = new Set<() => void>();
	let nativeShellNotifyQueued = false;
	const notifyNativeShell = (): void => {
		for(const listener of [...nativeShellListeners]){
			try { listener(); } catch(error) { console.error('vibeOS native shell listener failed', error); }
		}
	};
	nativeShellChanged = () => {
		if(nativeShellNotifyQueued)return;
		nativeShellNotifyQueued = true;
		queueMicrotask(() => {
			nativeShellNotifyQueued = false;
			notifyNativeShell();
		});
	};
	interface ShellSurfaceRecord {
		surface: GtkWmShellSurfaceInfo;
		painted: boolean;
		checking: boolean;
	}
	const shellSurfaces = new Map<string, ShellSurfaceRecord>();
	const shellKey = (surface: GtkWmShellSurfaceInfo): string => surface.kind + ':' + surface.id;
	const nativePanelWorkarea = (): PanelInsets => {
		const next: PanelInsets = {top: 0, right: 0, bottom: 0, left: 0};
		for(const {surface} of shellSurfaces.values()){
			// a panel with "Reserve space on borders" off or with autohide
			// reserves nothing, as xfwm4 reads no strut from it
			if(surface.kind !== 'panel' || !surface.mapped || !surface.struts)continue;
			const right = surface.x + surface.width;
			const bottom = surface.y + surface.height;
			if(surface.width >= surface.height){
				if(surface.y <= 0)next.top = Math.max(next.top, Math.min(window.innerHeight, bottom));
				if(bottom >= window.innerHeight)next.bottom = Math.max(next.bottom, Math.min(window.innerHeight, window.innerHeight - surface.y));
			}else{
				if(surface.x <= 0)next.left = Math.max(next.left, Math.min(window.innerWidth, right));
				if(right >= window.innerWidth)next.right = Math.max(next.right, Math.min(window.innerWidth, window.innerWidth - surface.x));
			}
		}
		return next;
	};
	// a painted panel and desktop are a usable shell. Another shell surface
	// (a second panel) that maps with them gets this long to paint as well,
	// so it does not pop in a moment later, but it cannot hold the takeover.
	const shellCompanionWaitMs = 1000;
	let companionTimer = 0;
	let companionWaited = false;
	const maybeTakeOver = (): void => {
		if(nativeShellActive || !nativeShellPreparing)return;
		const surfaces = [...shellSurfaces.values()];
		const paintedNative = (port: 'panel'|'xfdesktop'): boolean => {
			// The default-on list counts as well as the URL: with xfdesktop on
			// by default its JS desktop painted but never counted.
			if(!nativePortSelected(new URLSearchParams(window.location.search), port))return false;
			const kind = port === 'panel' ? 'dock' : 'desktop';
			return [...root.querySelectorAll<HTMLElement>('[data-wm-kind="' + kind + '"] [data-vgtk-shell-painted="' + port + '"]')]
				.some(element => element.isConnected && element.getBoundingClientRect().width > 0 && element.getBoundingClientRect().height > 0);
		};
		if(!paintedNative('xfdesktop') && !surfaces.some(record => record.painted && record.surface.kind === 'desktop'))return;
		if(!paintedNative('panel') && !surfaces.some(record => record.painted && record.surface.kind === 'panel'))return;
		if(!companionWaited && surfaces.some(record => !record.painted)){
			companionTimer ||= window.setTimeout(() => {
				companionWaited = true;
				maybeTakeOver();
			}, shellCompanionWaitMs);
			return;
		}
		window.clearTimeout(companionTimer);
		nativeShellActive = true;
		root.dataset.nativeShell = 'native';
		performance.mark('vibeos:shell-native');
		window.dispatchEvent(new Event('vibeos:shell-native'));
		// Exchanging the shell is not a move/resize request from an existing
		// HTML client. Preserve its bounds, even if a newly reserved panel
		// overlaps it. Maximized clients still follow the new workarea.
		applyWorkarea(nativePanelWorkarea(),true);
		gtkWmLayoutChanged();
		nativeShellChanged();
	};
	window.addEventListener('vibeos:native-shell-painted', maybeTakeOver);
	// the next frame, or a short timeout where frames do not come (a hidden or
	// throttled page), so a check never waits on rendering alone
	const nextFrame = (): Promise<void> => new Promise(resolve => {
		const timer = window.setTimeout(resolve, 100);
		requestAnimationFrame(() => {
			window.clearTimeout(timer);
			resolve();
		});
	});
	const checkShellPaint = async (key: string, record: ShellSurfaceRecord): Promise<void> => {
		// a mapped canvas can still be transparent until its first Broadway frame
		// (xfce4-panel maps its window seconds before it draws). Check until it
		// paints or goes away: a slow client must not be given up on.
		const unreadable = (): void => {
			// pixels that cannot be read (no 2d context, or getImageData throws)
			// cannot prove a paint, and must not hold the boot status either
			record.painted = true;
			maybeTakeOver();
		};
		const began = performance.now();
		try {
			for(;;){
				await nextFrame();
				// every frame at first, then a few times a second
				if(performance.now() - began > 3000)await new Promise(resolve => window.setTimeout(resolve, 200));
				if(shellSurfaces.get(key) !== record || !record.surface.canvas.isConnected)return;
				const canvas = record.surface.canvas;
				if(canvas.width < 1 || canvas.height < 1)continue;
				try {
					const snapshot = (canvas as HTMLCanvasElement & { vibeosSnapshot?: (w: number, h: number, sample: boolean) => Promise<ImageBitmap | null> }).vibeosSnapshot;
					if(snapshot){
						const bitmap = await snapshot(4, 1, true);
						if(!bitmap)continue;
						try {
							if(shellSurfaces.get(key) !== record || !canvas.isConnected)return;
							const sample = document.createElement('canvas');
							sample.width = 4;
							sample.height = 1;
							const ctx = sample.getContext('2d');
							if(!ctx)continue;
							ctx.drawImage(bitmap, 0, 0);
							const pixels = ctx.getImageData(0, 0, 4, 1).data;
							if(!pixels[3] && !pixels[7] && !pixels[11] && !pixels[15])continue;
							performance.mark('vibeos:shell-painted-' + record.surface.kind);
							record.painted = true;
							maybeTakeOver();
							return;
						} finally { bitmap.close(); }
					}
					const context = canvas.getContext('2d');
					if(!context){
						unreadable();
						return;
					}
					for(const [px, py] of [[0, 0], [0.5, 0.5], [0.9, 0.1], [0.1, 0.9]]){
						const x = Math.min(canvas.width - 1, Math.floor(canvas.width * px));
						const y = Math.min(canvas.height - 1, Math.floor(canvas.height * py));
						if(context.getImageData(x, y, 1, 1).data[3] === 0)continue;
						performance.mark('vibeos:shell-painted-' + record.surface.kind);
						record.painted = true;
						maybeTakeOver();
						return;
					}
				} catch {
					unreadable();
					return;
				}
			}
		} finally {
			// a later update of the surface checks it again
			record.checking = false;
		}
	};
	const onGtkShellSurface = (surface: GtkWmShellSurfaceInfo): void => {
		if(!nativeShellPreparing && !nativeShellActive)return;
		const key = shellKey(surface);
		if(!surface.mapped){
			shellSurfaces.delete(key);
			return;
		}
		let record = shellSurfaces.get(key);
		if(!record){
			performance.mark('vibeos:shell-mapped-' + surface.kind);
			record = {surface, painted: false, checking: false};
			shellSurfaces.set(key, record);
		}else record.surface = surface;
		if(!record.painted && !record.checking){
			record.checking = true;
			void checkShellPaint(key, record);
		}
		if(nativeShellActive)applyWorkarea(nativePanelWorkarea());
		maybeTakeOver();
	};
	const hostShell = (): void => {
		window.clearTimeout(companionTimer);
		companionTimer = 0;
		companionWaited = false;
		nativeShellPreparing = false;
		nativeShellActive = false;
		shellSurfaces.clear();
		root.dataset.nativeShell = 'legacy';
		applyWorkarea(legacyWorkarea,true);
		gtkWmLayoutChanged();
		nativeShellChanged();
		refreshApplicationMenu();
	};
	window.addEventListener('vibeos:native-shell-state', event => {
		const state = (event as CustomEvent<unknown>).detail;
		if(state === 'starting'){
			performance.mark('vibeos:shell-starting');
			nativeShellPreparing = true;
			root.dataset.nativeShell = 'starting';
			gtkWmLayoutChanged();
			nativeShellChanged();
			maybeTakeOver();
		}else if(state === 'host'){
			hostShell();
		}
	});
	const htmlWindow = (id: string): DesktopWindow | null => {
		const win = [...windowHandles.values()].find(item => item.element.dataset.windowId === id);
		return win && !win.element.hasAttribute('data-gtk-surface') ? win : null;
	};
	const htmlWindows = (): NativeShellWindow[] => [...windowHandles.values()].flatMap(win => {
		const element = win.element;
		if(element.hasAttribute('data-gtk-surface'))return [];
		const rect = element.getBoundingClientRect();
		return [{
			id: element.dataset.windowId ?? '',
			appId: element.dataset.desktopId || (element.dataset.appId ?? ''),
			desktopId: element.dataset.desktopId,
			program: element.dataset.windowProgram,
			pid: Number(element.dataset.processPid || element.dataset.gtkPid) || undefined,
			title: element.querySelector('.vo-window-title')?.textContent ?? '',
			icon: element.querySelector<HTMLImageElement>('.vo-title-icon')?.src ?? '',
			x: Math.round(rect.x),
			y: Math.round(rect.y),
			width: Math.round(rect.width),
			height: Math.round(rect.height),
			minimized: element.hidden,
			maximized: element.classList.contains('vo-maximized'),
			active: !element.hidden && element.classList.contains('vo-active'),
			workspaceHidden: element.classList.contains('vo-workspace-hidden'),
		}];
	});
	let nativeWindowIdentityModule: Promise<typeof import('./nativeWindowIdentity')> | null = null;
	const loadNativeWindowIdentity = (): Promise<typeof import('./nativeWindowIdentity')> =>
		(nativeWindowIdentityModule ??= import('./nativeWindowIdentity'));
	if(nativeEnabled && nativeKernelFeaturesWanted()){
		const warmIdentity = () => {
			if(nativeWindowIdentityModule)return;
			const load = () => { void loadNativeWindowIdentity().catch(() => { nativeWindowIdentityModule = null; }); };
			const ric = (window as Window & {requestIdleCallback?: (cb: () => void, opts?: {timeout: number}) => number}).requestIdleCallback;
			if(typeof ric === 'function')ric(load, {timeout: 1500});
			else window.setTimeout(load, 400);
		};
		window.addEventListener('vibeos:shell-native', warmIdentity, {once: true});
	}
	window.vibeosNativeShell = {
		...(nativeEnabled && nativeKernelFeaturesWanted() ? {resolveWindowIdentity: async (request: import('./nativeWindowIdentity').NativeWindowIdentityRequest) => (await loadNativeWindowIdentity()).resolveNativeWindowIdentity(request)} : {}),
		async pickWindow(signal) {
			const wm=window.vibeosGtkWm;
			if(!wm?.pickWindow)return -52;
			const picked=await wm.pickWindow(signal);
			if(!picked || signal?.aborted)return 0;
			const matches=[...windowHandles.values()].map(win=>win.element).filter(element=>{
				if(!element.isConnected)return false;
				if(picked.kind==='html')return element.dataset.windowId===picked.windowId&&!element.dataset.gtkSurface;
				return Number(element.dataset.gtkSurface)===picked.surfaceId&&element.dataset.windowId===picked.windowId;
			});
			if(matches.length!==1)return 0;
			const pid=Number(matches[0].dataset.processPid||matches[0].dataset.gtkPid||0);
			return Number.isSafeInteger(pid)&&pid>0?pid:0;
		},
		version: 1,
		state: () => {
			const value = root.dataset.nativeShell;
			if(value === 'native')return 'native';
			if(value === 'starting' || value === 'booting')return 'starting';
			return 'legacy';
		},
		windows: htmlWindows,
		subscribe(listener){
			nativeShellListeners.add(listener);
			try { listener(); } catch(error) { console.error('vibeOS native shell listener failed', error); }
			return () => nativeShellListeners.delete(listener);
		},
		activate(id){
			const win = htmlWindow(id);
			if(!win)return false;
			win.focus();
			return true;
		},
		setMinimized(id, minimized){
			const win = htmlWindow(id);
			if(!win)return false;
			if(minimized)win.minimize();
			else win.focus();
			return true;
		},
		setMaximized(id, maximized){
			const win = htmlWindow(id);
			if(!win)return false;
			if(win.isMaximized() !== maximized)win.toggleMaximize();
			return true;
		},
		close(id){
			const win = htmlWindow(id);
			if(!win)return false;
			win.close();
			return true;
		},
	};

	// vibeOS is the window manager of GTK Broadway toplevels (src/dom/gtkWm.ts)
	const gtkWm = installGtkWm({
		api,
		root,
		windowsLayer,
		workarea: () => workarea,
		displayArea: () => nativeShellPreparing || nativeShellActive ? {top: 0, right: 0, bottom: 0, left: 0} : workarea,
		shellSurface: onGtkShellSurface,
	});
	gtkWmLayoutChanged = () => gtkWm.layoutChanged();

	scheduleIdleAfterPaint(() => {
		mountDesktopIcons({
			host: root,
			api,
			openFileManager(path){openFileManager(api,path);},
		});
	}, 500, 0);

	// the applications folder (src/dom/appRegistry.ts): vibeOS's applications
	// are .desktop files that every menu, launcher and shortcut starts by id
	installApplicationRegistry(api);
	registerApplications(api);
	const launchApp = (appId: string): void => {
		openVibeosApp(appId);
	};
	docklike = createDocklikeTaskbar(taskButtons, [
		{id: 'browser', title: 'vibeBrowser', icon: iconUrl('apps/16/internet-web-browser.png'), launch: () => api.openBrowser()},
		{id: 'editor', title: 'Text Editor', icon: iconUrl('categories/16/applications-office.png'), launch: () => launchApp('text-editor')},
		{id: 'shell', title: 'Terminal', icon: iconUrl('apps/16/bash.png'), launch: () => launchApp('terminal')},
		// the JS terminal is a demo. The full build's panel does not launch it.
		...(nativeEnabled ? [] : [{id: 'terminal', title: 'JS Terminal', icon: iconUrl('apps/16/bash.png'), launch: () => launchApp('js-terminal')}]),
		{id: 'settings', title: 'vibeOS Settings', icon: iconUrl('categories/16/package_settings.png'), launch: () => launchApp('settings')},
		{id: 'emulator', title: 'vibeBox', icon: iconUrl('devices/16/computer.png'), launch: () => api.openEmulator()},
		{id: 'wallpaper', title: 'Wallpaper Picker', icon: iconUrl('apps/24/preferences-desktop-wallpaper.png'), launch: () => launchApp('wallpaper-picker')},
	]);
	for(const item of readWebLaunchers()){
		docklike.registerLauncher({
			id: item.id,
			title: item.title,
			icon: item.icon,
			launch: () => {openWebApp(item.title, item.url, item.icon, item.width, item.height);},
		});
	}

	// the XFCE applications menu of the applications folder
	const readApplications = (): AppEntry[] => menuAppEntries();
	const menuItemsOf = (container: HTMLElement): HTMLButtonElement[] =>
		[...container.querySelectorAll<HTMLButtonElement>(':scope > .vo-menu-entry > .vo-menu-item')];
	const clearSelectionIn = (container: HTMLElement): void => {
		for(const selected of container.querySelectorAll<HTMLElement>('.vo-menu-item.vo-selected, .vo-menu-item[aria-selected="true"]')){
			selected.classList.remove('vo-selected');
			selected.removeAttribute('aria-selected');
		}
	};
	const collapseSubmenusIn = (container: HTMLElement, exceptRow?: HTMLElement | null): void => {
		for(const sibling of container.children){
			if(sibling === exceptRow || !(sibling instanceof HTMLElement))continue;
			for(const expanded of sibling.querySelectorAll<HTMLElement>('.vo-expanded')){
				expanded.classList.remove('vo-expanded');
				expanded.querySelector(':scope > .vo-menu-item')?.setAttribute('aria-expanded', 'false');
			}
			sibling.classList.remove('vo-expanded');
			sibling.querySelector(':scope > .vo-menu-item')?.setAttribute('aria-expanded', 'false');
			clearSelectionIn(sibling);
		}
	};
	const positionSubmenu = (submenu: HTMLElement): void => {
		submenu.style.left = '';
		submenu.style.right = '';
		submenu.style.top = '';
		const rect = submenu.getBoundingClientRect();
		if(rect.width === 0 && rect.height === 0)return;
		if(rect.right > window.innerWidth - 4){
			submenu.style.left = 'auto';
			submenu.style.right = '100%';
		}
		if(rect.bottom > window.innerHeight - 4){
			const overflow = rect.bottom - (window.innerHeight - 4);
			submenu.style.top = `${-5 - overflow}px`;
		}
	};
	const expandMenuRow = (row: HTMLElement): void => {
		const container = row.parentElement;
		if(container)collapseSubmenusIn(container, row);
		const submenu = row.querySelector<HTMLElement>(':scope > .vo-submenu');
		if(!submenu)return;
		row.classList.add('vo-expanded');
		row.querySelector(':scope > .vo-menu-item')?.setAttribute('aria-expanded', 'true');
		positionSubmenu(submenu);
	};
	const selectMenuItem = (
		item: HTMLButtonElement,
		options?: {focus?: boolean; keyboard?: boolean; openSubmenu?: boolean},
	): void => {
		applicationMenu.classList.toggle('vo-keyboard-nav', Boolean(options?.keyboard));
		const row = item.closest<HTMLElement>('.vo-menu-entry');
		const container = row?.parentElement;
		if(container){
			for(const sibling of menuItemsOf(container)){
				if(sibling === item)continue;
				sibling.classList.remove('vo-selected');
				sibling.removeAttribute('aria-selected');
			}
			collapseSubmenusIn(container, row);
		}
		item.classList.add('vo-selected');
		item.setAttribute('aria-selected', 'true');
		if(row && options?.openSubmenu)expandMenuRow(row);
		if(options?.focus)item.focus({preventScroll: true});
	};
	const buildRow = (entry: AppEntry): HTMLElement => {
		if(entry.separator){
			const separator = create('div', 'vo-menu-separator');
			separator.setAttribute('role', 'separator');
			return separator;
		}
		const row = create('div', 'vo-menu-entry');
		const item = create('button', 'vo-menu-item');
		item.type = 'button';
		item.setAttribute('role', 'menuitem');
		if(entry.desktopId)item.dataset.desktopId = entry.desktopId;
		if(entry.description)item.title = entry.description;
		const picture = create('img');
		picture.alt = '';
		picture.loading = 'lazy';
		picture.decoding = 'async';
		setIconImage(picture, entry.iconName ?? entry.icon);
		const showGeneric = xfconf.getProperty('xfce4-panel', '/plugins/plugin-1/show-generic-names');
		const label = create('span', '', showGeneric && entry.genericName ? entry.genericName : entry.label);
		item.append(picture, label);
		row.append(item);
		if(entry.children?.length) {
			const arrow = create('span', 'vo-menu-arrow', '▸');
			arrow.setAttribute('aria-hidden', 'true');
			item.append(arrow);
			item.setAttribute('aria-haspopup', 'menu');
			item.setAttribute('aria-expanded', 'false');
			const submenu = create('div', 'vo-submenu');
			submenu.setAttribute('role', 'menu');
			for(const child of entry.children)submenu.append(buildRow(child));
			row.append(submenu);
			item.addEventListener('click', (event) => {
				event.stopPropagation();
				selectMenuItem(item, {openSubmenu: true});
			});
			row.addEventListener('pointerenter', () => {
				selectMenuItem(item, {openSubmenu: true});
			});
		} else {
			item.addEventListener('click', (event) => {
				event.stopPropagation();
				setMenu(false);
				entry.action?.();
			});
			row.addEventListener('pointerenter', () => {
				selectMenuItem(item);
			});
		}
		return row;
	};
	applicationMenu.addEventListener('pointermove', () => {
		applicationMenu.classList.remove('vo-keyboard-nav');
	});
	applicationMenu.addEventListener('pointerleave', () => {
		if(applicationMenu.classList.contains('vo-keyboard-nav'))return;
		for(const selected of applicationMenu.querySelectorAll<HTMLElement>('.vo-menu-item.vo-selected')){
			const row = selected.closest<HTMLElement>('.vo-menu-entry');
			if(row?.classList.contains('vo-expanded'))continue;
			selected.classList.remove('vo-selected');
			selected.removeAttribute('aria-selected');
		}
	});
	applicationMenu.addEventListener('keydown', (event) => {
		if(applicationMenu.hidden)return;
		const active =
			(document.activeElement instanceof HTMLButtonElement && document.activeElement.classList.contains('vo-menu-item')
				? document.activeElement
				: applicationMenu.querySelector<HTMLButtonElement>('.vo-menu-item.vo-selected')) ?? null;
		const activeRow = active?.closest<HTMLElement>('.vo-menu-entry') ?? null;
		const container = activeRow?.parentElement ?? applicationMenu;
		const items = menuItemsOf(container);
		if(!items.length)return;
		const index = active ? items.indexOf(active) : -1;
		switch(event.key){
			case 'ArrowDown': {
				event.preventDefault();
				event.stopPropagation();
				const next = items[(index + 1 + items.length) % items.length];
				selectMenuItem(next, {focus: true, keyboard: true});
				return;
			}
			case 'ArrowUp': {
				event.preventDefault();
				event.stopPropagation();
				const prev = items[index <= 0 ? items.length - 1 : index - 1];
				selectMenuItem(prev, {focus: true, keyboard: true});
				return;
			}
			case 'Home': {
				event.preventDefault();
				event.stopPropagation();
				selectMenuItem(items[0], {focus: true, keyboard: true});
				return;
			}
			case 'End': {
				event.preventDefault();
				event.stopPropagation();
				selectMenuItem(items[items.length - 1], {focus: true, keyboard: true});
				return;
			}
			case 'ArrowRight': {
				if(!activeRow)return;
				const submenu = activeRow.querySelector<HTMLElement>(':scope > .vo-submenu');
				if(!submenu)return;
				event.preventDefault();
				event.stopPropagation();
				expandMenuRow(activeRow);
				const firstChild = menuItemsOf(submenu)[0];
				if(firstChild)selectMenuItem(firstChild, {focus: true, keyboard: true});
				return;
			}
			case 'ArrowLeft': {
				if(!container.classList.contains('vo-submenu'))return;
				const parentRow = container.closest<HTMLElement>('.vo-menu-entry');
				const parentItem = parentRow?.querySelector<HTMLButtonElement>(':scope > .vo-menu-item');
				if(!parentRow || !parentItem)return;
				event.preventDefault();
				event.stopPropagation();
				parentRow.classList.remove('vo-expanded');
				parentItem.setAttribute('aria-expanded', 'false');
				clearSelectionIn(container);
				selectMenuItem(parentItem, {focus: true, keyboard: true});
				return;
			}
			case 'Enter':
			case ' ': {
				if(!active)return;
				event.preventDefault();
				event.stopPropagation();
				const submenu = activeRow?.querySelector<HTMLElement>(':scope > .vo-submenu');
				if(activeRow && submenu){
					expandMenuRow(activeRow);
					const firstChild = menuItemsOf(submenu)[0];
					if(firstChild)selectMenuItem(firstChild, {focus: true, keyboard: true});
				}else{
					active.click();
				}
				return;
			}
		}
	});
	let applicationMenuDirty = true;
	let applicationMenuTimer = 0;
	const applyLauncherButtonSettings = () => {
		const channel = 'xfce4-panel';
		const icon = xfconf.getProperty(channel, '/plugins/plugin-1/button-icon');
		const title = xfconf.getProperty(channel, '/plugins/plugin-1/button-title');
		const showTitle = xfconf.getProperty(channel, '/plugins/plugin-1/show-button-title');
		launcherImage.src = iconUrl(icon);
		launcherCaption.textContent = title;
		launcherCaption.hidden = !showTitle;
		launcher.title = title;
		launcher.classList.toggle('vo-applications-icon-only', !showTitle);
		// applicationsmenu.c sizes the button to its content: the icon and the
		// title, or a square of the panel row without the title
		launcher.style.width = showTitle ? 'auto' : 'var(--vo-panel-row-size, 26px)';
		launcher.style.minWidth = '';
	};
	const applyMenuItemSettings = () => {
		const channel = 'xfce4-panel';
		const showIcons = xfconf.getProperty(channel, '/plugins/plugin-1/show-menu-icons');
		const showTooltips = xfconf.getProperty(channel, '/plugins/plugin-1/show-tooltips');
		const genericNames = xfconf.getProperty(channel, '/plugins/plugin-1/show-generic-names');
		applicationMenu.classList.toggle('vo-hide-menu-icons', !showIcons);
		applicationMenu.classList.toggle('vo-hide-menu-tooltips', !showTooltips);
		applicationMenu.classList.toggle('vo-show-generic-names', genericNames);
		if(!showTooltips){
			for(const item of applicationMenu.querySelectorAll<HTMLElement>('.vo-menu-item')){
				item.removeAttribute('title');
			}
		}
	};
	const renderApplicationMenu = () => {
		applicationMenuDirty = false;
		if(applicationMenuTimer){
			window.clearTimeout(applicationMenuTimer);
			applicationMenuTimer = 0;
		}
		applicationMenu.replaceChildren(...readApplications().map(buildRow));
		applyMenuItemSettings();
	};
	const scheduleApplicationMenuRender = () => {
		if(!applicationMenu.hidden){
			renderApplicationMenu();
			return;
		}
		applicationMenuDirty = true;
		if(applicationMenuTimer)return;
		applicationMenuTimer = window.setTimeout(() => {
			applicationMenuTimer = 0;
			if(applicationMenuDirty)renderApplicationMenu();
		}, 0);
	};
	const applyApplicationsMenuSettings = () => {
		applyLauncherButtonSettings();
		if(!applicationMenuDirty)applyMenuItemSettings();
	};
	refreshApplicationMenu = scheduleApplicationMenuRender;
	applyLauncherButtonSettings();
	scheduleIdleAfterPaint(() => {
		if(applicationMenuDirty)renderApplicationMenu();
	}, 250, 0);
	onApplicationsChanged(() => {
		scheduleApplicationMenuRender();
	});
	xfconf.subscribe(() => {
		applyLauncherButtonSettings();
		scheduleApplicationMenuRender();
	}, {channel: 'xfce4-panel'});
	// Open the menu beside the Applications Menu button on whichever panel and
	// edge holds it, measured from the panel's untransformed geometry.
	const placeApplicationMenu = () => {
		const owner = launcher.closest<HTMLElement>('.vo-panel');
		const panelId = owner?.dataset.panelId === undefined ? null : Number(owner.dataset.panelId);
		const rect = panelId === null || owner?.hidden ? null : panelPlugins?.panelRect(panelId) ?? null;
		applicationMenu.style.bottom = 'auto';
		if(!rect || !launcher.isConnected){
			applicationMenu.style.left = workarea.left + 'px';
			applicationMenu.style.top = workarea.top + 'px';
			return;
		}
		const x = rect.x + launcher.offsetLeft;
		const y = rect.y + launcher.offsetTop;
		const edge = owner?.dataset.edge;
		const width = applicationMenu.offsetWidth || 190;
		if(edge === 'left'){
			applicationMenu.style.left = (x + launcher.offsetWidth) + 'px';
			applicationMenu.style.top = y + 'px';
		}else if(edge === 'right'){
			applicationMenu.style.left = Math.max(0, x - width) + 'px';
			applicationMenu.style.top = y + 'px';
		}else if(edge === 'bottom' || y + launcher.offsetHeight / 2 > window.innerHeight / 2){
			applicationMenu.style.left = Math.min(x, window.innerWidth - width) + 'px';
			applicationMenu.style.top = 'auto';
			applicationMenu.style.bottom = (window.innerHeight - y) + 'px';
		}else{
			applicationMenu.style.left = Math.min(x, window.innerWidth - width) + 'px';
			applicationMenu.style.top = (y + launcher.offsetHeight) + 'px';
		}
	};
	const setMenu = (open: boolean) => {
		if(open && applicationMenuDirty)renderApplicationMenu();
		applicationMenu.classList.remove('vo-keyboard-nav');
		clearSelectionIn(applicationMenu);
		collapseSubmenusIn(applicationMenu);
		applicationMenu.hidden = !open;
		document.body.classList.toggle('vo-desktop-menu-open', open);
		if(open){
			placeApplicationMenu();
			applicationMenu.focus({preventScroll: true});
		}
		launcher.classList.toggle('vo-open', open);
		launcher.setAttribute('aria-expanded', String(open));
	};
	window.addEventListener('blur', () => {
		dismissMenus();
	});
	const createDesktopFile = async (kind: 'folder' | 'file'): Promise<void> => {
		const name = window.prompt(kind === 'folder' ? 'New folder name:' : 'New file name:',
			kind === 'folder' ? 'New Folder' : 'New File.txt');
		if(name === null)return;
		if(!name || name === '.' || name === '..' || name !== name.trim() ||
			name.length > 120 || /[\/\\\u0000-\u001f\u007f]/.test(name)){
			window.alert('Choose a valid name without slashes or control characters.');
			return;
		}
		try{
			const {fs} = await getKernel();
			const desktopDirectory = '/home/user/Desktop';
			await fs.mkdir(desktopDirectory, {recursive: true});
			const target = desktopDirectory + '/' + name;
			if(await fs.exists(target)){
				window.alert('A file or folder with that name already exists.');
				return;
			}
			if(kind === 'folder')await fs.mkdir(target);
			else await fs.writeFile(target, '');
			window.dispatchEvent(new Event('vibeos:files-changed'));
		}catch(error){
			window.alert('Could not create the ' + kind + ': ' + (error instanceof Error ? error.message : String(error)));
		}
	};
	const desktopMenus = createDesktopContextMenu({
		root,
		launch: launchApp,
		applications: () => readApplications(),
		openApplications: () => {
			setMenu(true);
			const first = menuItemsOf(applicationMenu)[0];
			if(first)selectMenuItem(first, {focus: true, keyboard: true});
		},
		listWindows: () => [...windowHandles.values()],
		createLauncher: () => {
			void openLauncherEditorDialog({
				api,
				mode: 'create-launcher',
				directory: '/home/user/Desktop',
			});
		},
		createUrlLink: () => {
			void openLauncherEditorDialog({
				api,
				mode: 'create-link',
				directory: '/home/user/Desktop',
			});
		},
		...(globalThis.crossOriginIsolated ? {
			createFolder: () => {void createDesktopFile('folder');},
			createFile: () => {void createDesktopFile('file');},
			canPaste: () => guestClipboardGet() !== null,
			paste: () => {
				void (async()=>{
					try {
						await (await getKernel()).fs.mkdir('/home/user/Desktop',{recursive:true});
						await guestClipboardPaste('/home/user/Desktop');
					}catch(error){
						window.alert('Cannot paste onto desktop: ' + (error instanceof Error ? error.message : String(error)));
					}
				})();
			},
		} : {}),
		refresh: () => {
			renderApplicationMenu();
			applyApplicationsMenuSettings();
			docklike?.refreshAll();
			window.dispatchEvent(new Event('vibeos:files-changed'));
		},
		panelTop: () => workarea.top,
		panelBottom: () => workarea.bottom,
	});
	const listWindows = (): DesktopWindow[] => [...windowHandles.values()];
	const popup = createPanelPopup(root);
	const workspaces = createWorkspaces(windowsLayer, listWindows);
	const session = createSessionController({root, listWindows, userName: 'user'});
	// xfce4-session-logout (the menu's Log Out) is the legacy session's dialog
	registerProgram('xfce4-session-logout', () => {
		session.showLogoutDialog();
		return true;
	});
	panelPlugins = createPanelPlugins({
		root, panel, applications: launcher, tasks: taskButtons, clock, leave, windowsLayer, popup, workspaces, session,
		userName: 'user',
		listWindows,
		menuEntries: readApplications,
		openUrl: url => api.openBrowser(url),
		showDesktop: () => toggleShowDesktop(),
		openFolder: path => openFileManager(api, path),
		openFile: path => openFileManager(api, path.slice(0, path.lastIndexOf('/')) || '/', path),
		openTerminal: path => openShellTerminal(api, path),
	});
	const panelDialogs = createPanelDialogs({
		api,
		manager: () => panelPlugins,
		menuEntries: readApplications,
		openUrl: url => api.openBrowser(url),
		openSettings: (tab, panelId) => openXfceSettings(api, 'panel', tab, panelId),
	});
	const panelMenus = createPanelContextMenu({
		root, popup,
		pluginAt: target => {
			const id = pluginFor(target);
			const type = id === null ? null : pluginType(id);
			if(id === null || !type)return null;
			return {
				id, name: panelPluginInfo[type].name, configurable: panelPluginInfo[type].configurable,
				// plugins/pager/pager.c adds its own entry to the plugin menu.
				extra: type === 'pager' ? [{label: 'Workspace Settings...', icon: 'apps/16/cs-screen.png', activate: () => panelDialogs.workspaceSettings()}] : [],
			};
		},
		panelAt: target => panelWindowFor(target),
		isLocked: panelId => readPanelWindow(panelId).locked,
		setLocked: (panelId, locked) => xfconf.setProperty('xfce4-panel', `/panels/panel-${panelId}/position-locked` as const, locked),
		properties: plugin => panelDialogs.properties(plugin),
		about: plugin => panelDialogs.about(plugin),
		move: plugin => panelPlugins?.beginMove(plugin),
		remove: plugin => panelDialogs.removePlugin(plugin),
		addItems: panelId => panelDialogs.addItems(panelId),
		preferences: panelId => openXfceSettings(api, 'panel', 'Display', panelId),
		logout: () => session.showLogoutDialog(),
		help: () => api.openBrowser('https://docs.xfce.org/xfce/xfce4-panel/start'),
		aboutPanel: () => panelDialogs.aboutPanel(),
	});
	dismissMenus = () => {
		setMenu(false);
		desktopMenus.dismiss();
		panelMenus.dismiss();
	};
	let launcherHandledDown = false;
	let lastLauncherDownAt = 0;
	const toggleApplicationsLauncher = (event: Event) => {
		event.stopPropagation();
		desktopMenus.dismiss();
		panelMenus.dismiss();
		setMenu(applicationMenu.hidden);
	};
	launcher.addEventListener('pointerdown', (event) => {
		if(event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)return;
		launcherHandledDown = true;
		lastLauncherDownAt = Date.now();
		toggleApplicationsLauncher(event);
	});
	launcher.addEventListener('click', (event) => {
		// Ignore click events synthesized from the same pointer press (including
		// touch/trackpad cases where pointercancel fires or event.detail is 0).
		if(launcherHandledDown || (lastLauncherDownAt > 0 && Date.now() - lastLauncherDownAt < 400)){
			launcherHandledDown = false;
			event.stopPropagation();
			return;
		}
		toggleApplicationsLauncher(event);
	});
	launcher.addEventListener('pointercancel', () => {
		launcherHandledDown = false;
	});

	const setShowingDesktop = (show: boolean): void => {
		if(show === showingDesktop)return;
		showingDesktop = show;
		wmHostChanged();
		if(!show){
			// restore bottom to top so the stacking order and the active window come back.
			const restore = [...windowsHiddenForDesktop].sort((a,b) => Number(a.element.style.zIndex) - Number(b.element.style.zIndex));
			windowsHiddenForDesktop = [];
			for(const win of restore)if(win.element.isConnected)win.focus();
			return;
		}
		windowsHiddenForDesktop = [...windowHandles.values()].filter(win => onCurrentWorkspace(win.element));
		for(const win of windowsHiddenForDesktop)win.minimize();
	};
	exitShowingDesktop = () => setShowingDesktop(false);
	const toggleShowDesktop = (): void => setShowingDesktop(!showingDesktop);
	const wmHost = installWmHost({root,windowsLayer,listWindows,workspaces,
		workarea: () => workarea, setDockInsets(insets){
			if(Object.keys(insets).every(edge => insets[edge as keyof PanelInsets] === dockInsets[edge as keyof PanelInsets]))return;
			dockInsets = insets;applyWorkarea(rawWorkarea,nativeShellPreparing && !nativeShellActive);
		}, getShowingDesktop: () => showingDesktop, setShowingDesktop,
		unminimize: win => {if(win.element.hidden)restoreWindows.get(win.element)?.();},
		fullscreen: win => {if(!win.element.classList.contains('vo-xfwm-fullscreen'))xfwmWindowOps.get(win.element)?.toggleFullscreen();},
		unfullscreen: win => {if(win.element.classList.contains('vo-xfwm-fullscreen'))xfwmWindowOps.get(win.element)?.toggleFullscreen();},
		moveWindow: (win, workspace, x, y) => {
			const node = win.element;
			if(workspaces.workspaceOf(node) !== workspace){
				node.classList.remove('vo-active');
				workspaces.moveTo(node, workspace);
				activateTopWindow(node);
				docklike?.refreshAll();
			}
			if(typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y) &&
				!win.isMaximized() && !node.classList.contains('vo-xfwm-fullscreen') && !isWindowInteractivelyMovingOrResizing(node)){
				const width = readLayoutPx(node, 'width', node.offsetWidth) || 320;
				const height = readLayoutPx(node, 'height', node.offsetHeight) || 240;
				positionInsideDesktop(node, width, height, Math.round(x), Math.round(y), false);
			}
		},
	});
	wmHostChanged = wmHost.changed;
	const activeWindow = (): DesktopWindow | undefined => {
		const node = windowsLayer.querySelector<HTMLElement>('.vo-window.vo-active:not([hidden])');
		return node ? windowHandles.get(node) : undefined;
	};
	const cycleWindow = (): void => {
		const visible = [...windowHandles.values()].filter(win => onCurrentWorkspace(win.element));
		if(visible.length < 2)return;
		visible.sort((a,b) => Number(a.element.style.zIndex) - Number(b.element.style.zIndex));
		visible[0].focus();
	};
	const cycle = createXfwmCycle(root, {
		windows: () => [...windowHandles.values()]
			.sort((a, b) => Number(b.element.style.zIndex) - Number(a.element.style.zIndex))
			.map(win => ({
				element: win.element,
				title: win.element.querySelector('.vo-window-title')?.textContent ?? '',
				icon: win.element.querySelector<HTMLImageElement>('.vo-title-icon')?.src ?? '',
				appId: win.element.dataset.appId ?? '',
				minimized: win.element.hidden,
				workspace: workspaces.workspaceOf(win.element),
				sticky: win.element.classList.contains('vo-sticky'),
				skipTaskbar: win.element.dataset.gtkSkipTaskbar === 'true',
				skipPager: win.element.dataset.gtkSkipPager === 'true',
			})),
		activeWorkspace: () => workspaces.active(),
		activeElement: () => activeWindow()?.element ?? null,
		activate: (element) => {
			const win = windowHandles.get(element);
			if(!win)return;
			if(workspaces.workspaceOf(element) !== workspaces.active() && !element.classList.contains('vo-sticky'))
				workspaces.activate(workspaces.workspaceOf(element));
			win.focus();
		},
		raise: (element) => {
			topWindow++;
			element.style.zIndex = String(stackBase(element) + topWindow);
		},
		restoreStacking: (order) => {
			// cancel: the stacking from before the cycle (topmost first)
			for(const element of [...order].reverse()){
				topWindow++;
				element.style.zIndex = String(stackBase(element) + topWindow);
			}
		},
	});
	// the xfwm4 actions of keyboard.c and events.c; false leaves the key to
	// the page (a workspace that does not exist, no window to act on)
	const runXfwmAction = (action: XfwmAction, event: KeyboardEvent): boolean => {
		const win = activeWindow();
		const ops = win ? xfwmWindowOps.get(win.element) : undefined;
		const element = win?.element ?? null;
		const goto = /^workspace_(\d+)_key$/.exec(action);
		if(goto){
			const index = Number(goto[1]) - 1;
			if(index >= workspaces.count())return false;
			switchWorkspace(workspaces, index);
			return true;
		}
		const send = /^move_window_workspace_(\d+)_key$/.exec(action);
		if(send){
			const index = Number(send[1]) - 1;
			if(!element || index >= workspaces.count())return false;
			ops?.raise();
			workspaces.moveTo(element, index);
			return true;
		}
		const tiles: Partial<Record<XfwmAction, TileMode>> = {
			tile_up_key: 'up', tile_down_key: 'down', tile_left_key: 'left', tile_right_key: 'right',
			tile_up_left_key: 'up-left', tile_up_right_key: 'up-right', tile_down_left_key: 'down-left', tile_down_right_key: 'down-right',
		};
		const mode = tiles[action];
		if(mode){
			if(!ops)return false;
			ops.tile(mode);
			return true;
		}
		switch(action){
			case 'cycle_windows_key': case 'switch_window_key': case 'switch_application_key':
				cycle.start(action, event, false);
				return true;
			case 'cycle_reverse_windows_key':
				cycle.start('cycle_windows_key', event, true);
				return true;
			case 'show_desktop_key': toggleShowDesktop(); return true;
			case 'next_workspace_key': switchWorkspace(workspaces, workspaces.active() + 1); return true;
			case 'prev_workspace_key': switchWorkspace(workspaces, workspaces.active() - 1); return true;
			case 'left_workspace_key': moveInLayout(workspaces, 0, -1); return true;
			case 'right_workspace_key': moveInLayout(workspaces, 0, 1); return true;
			case 'up_workspace_key': moveInLayout(workspaces, -1, 0); return true;
			case 'down_workspace_key': moveInLayout(workspaces, 1, 0); return true;
			case 'add_workspace_key': insertWorkspace(workspaces, workspaces.count()); return true;
			case 'add_adjacent_workspace_key': insertWorkspace(workspaces, workspaces.active() + 1); return true;
			case 'del_workspace_key': deleteWorkspace(workspaces, workspaces.count() - 1); return true;
			case 'del_active_workspace_key': deleteWorkspace(workspaces, workspaces.active()); return true;
		}
		if(!win || !ops || !element)return false;
		switch(action){
			case 'close_window_key': win.close(); break;
			case 'hide_window_key': win.minimize(); break;
			case 'maximize_window_key': win.toggleMaximize(); break;
			case 'maximize_horiz_key': ops.maximizeAxis('horiz'); break;
			case 'maximize_vert_key': ops.maximizeAxis('vert'); break;
			case 'fill_window_key': ops.fill('both'); break;
			case 'fill_horiz_key': ops.fill('horiz'); break;
			case 'fill_vert_key': ops.fill('vert'); break;
			case 'shade_window_key': ops.toggleShade(); break;
			case 'stick_window_key': ops.toggleStick(); break;
			case 'above_key': ops.toggleAbove(); break;
			case 'fullscreen_key': ops.toggleFullscreen(); break;
			case 'raise_window_key': ops.raise(); break;
			case 'lower_window_key': ops.lower(); break;
			case 'raiselower_window_key': {
				const top = [...windowsLayer.querySelectorAll<HTMLElement>(':scope > .vo-window')]
					.filter(onCurrentWorkspace).every(node => node === element || Number(node.style.zIndex) < Number(element.style.zIndex));
				if(top)ops.lower();
				else ops.raise();
				break;
			}
			case 'move_window_key': ops.moveResize('move'); break;
			case 'resize_window_key': ops.moveResize('resize'); break;
			case 'popup_menu_key': ops.openMenu(); break;
			case 'move_window_next_workspace_key': switchWorkspace(workspaces, workspaces.active() + 1, element); break;
			case 'move_window_prev_workspace_key': switchWorkspace(workspaces, workspaces.active() - 1, element); break;
			case 'move_window_left_workspace_key': moveInLayout(workspaces, 0, -1, element); break;
			case 'move_window_right_workspace_key': moveInLayout(workspaces, 0, 1, element); break;
			case 'move_window_up_workspace_key': moveInLayout(workspaces, -1, 0, element); break;
			case 'move_window_down_workspace_key': moveInLayout(workspaces, 1, 0, element); break;
			// one monitor: there is no other monitor to move to
			default: return false;
		}
		return true;
	};
	// scroll_workspaces: the mouse wheel on the desktop (the HTML wallpaper
	// or xfdesktop's window) switches workspaces like workspaceSwitch ()
	let lastDesktopWheelAt = 0;
	const scrollDesktopWorkspace = (direction: number): void => {
		if(!xfwmOption('/general/scroll_workspaces') || direction === 0)return;
		const now = performance.now();
		if(now - lastDesktopWheelAt < 120)return;
		lastDesktopWheelAt = now;
		switchWorkspace(workspaces, workspaces.active() + (direction > 0 ? 1 : -1));
	};
	window.addEventListener('vibeos:desktop-workspace-scroll', (event) => {
		const detail = (event as CustomEvent<{direction?: number}>).detail;
		if(detail && typeof detail.direction === 'number')scrollDesktopWorkspace(detail.direction);
	});
	windowsLayer.addEventListener('wheel', (event) => {
		const target = event.target;
		if(!(target instanceof Element))return;
		const targetWin = target.closest('.vo-window');
		if(!(targetWin instanceof HTMLElement))return;
		if(targetWin.classList.contains('vo-active'))return;
		// Prevent scrolling an unfocused window that sits underneath the active
		// window (or underneath any higher-z visible window covering the pointer).
		const targetZ = Number.parseInt(targetWin.style.zIndex || '0', 10) || 0;
		const px = event.clientX;
		const py = event.clientY;
		const children = windowsLayer.children;
		for(let i = 0; i < children.length; i++){
			const child = children[i];
			if(!(child instanceof HTMLElement) || child === targetWin)continue;
			if(child.hidden || child.classList.contains('vo-window-closing'))continue;
			const childZ = Number.parseInt(child.style.zIndex || '0', 10) || 0;
			if(childZ <= targetZ)continue;
			const rect = child.getBoundingClientRect();
			if(px >= rect.left && px <= rect.right && py >= rect.top && py <= rect.bottom){
				event.preventDefault();
				event.stopPropagation();
				return;
			}
		}
		// Also block wheel events on inactive windows whenever an active modal/dialog is open.
		const activeWin = windowsLayer.querySelector('.vo-window.vo-active');
		if(activeWin instanceof HTMLElement && (activeWin.dataset.modal === 'true' || activeWin.querySelector('.g-dialog, [role="dialog"]') !== null)){
			event.preventDefault();
			event.stopPropagation();
		}
	}, {capture: true, passive: false});
	root.addEventListener('wheel', (event) => {
		if(!xfwmOption('/general/scroll_workspaces') || event.deltaY === 0 || easyClickHeld(event))return;
		const target = event.target;
		if(!(target instanceof Element))return;
		if(target.closest('.g-menu, .g-dialog, [role="menu"], [role="dialog"], .vo-window, .vo-panel, [data-wm-kind="popup"], [data-wm-kind="dock"]'))return;
		const desktop = target === root || target === windowsLayer || target === wallpaper ||
			target.closest('canvas[data-gtk-shell="desktop"], .vgtk-xfdesktop') !== null;
		if(!desktop)return;
		scrollDesktopWorkspace(event.deltaY > 0 ? 1 : -1);
	}, {passive: true});
	document.addEventListener('pointermove', (event) => {
		if(event.buttons === 0)edgeWrap(event.clientX, null);
	}, {capture: true, passive: true});
	const shortcutFromEvent = (event: KeyboardEvent): string | null => {
		const raw = event.key === ' ' ? 'Space' : event.key.startsWith('Arrow') ? event.key.slice(5) : event.key;
		const modifiers = [
			event.ctrlKey ? 'Ctrl' : '',
			event.altKey ? 'Alt' : '',
			event.shiftKey ? 'Shift' : '',
			event.metaKey ? 'Meta' : '',
		].filter(Boolean);
		try{return normalizeShortcut([...modifiers, raw].join('+'));}
		catch{return null;}
	};
	// xfsettingsd and xfwm4 grab their keys globally, so the bindings run in the capture
	// phase before a focused app (xterm, an editor) can consume the chord. While the lock
	// screen or the greeter makes the desktop inert, like a keyboard grab, none of them run.
	// a command of the running native session, as xfsettingsd runs a bound command.
	// The nativeEnabled test keeps nativeSession out of the lite bundle
	// (check-build fails when lite bundles /native/session/).
	const runNative = (argv: string[]): void => {
		if(!nativeEnabled)return;
		void import('./nativeSession').then(async nativeSession => {
			const running = nativeSession.runningNativeSession();
			if(!running)return;
			if(running.replacesNative?.(argv[0])){
				if(!await running.launchNative?.(argv))throw Error('Native shortcut launch failed: ' + argv[0]);
				return;
			}
			running.spawn(argv, {nativeOnly: true});
		}).catch(error => console.error('Native shortcut failed', error));
	};
	let screenshotInFlight = false;
	const captureDesktopScreenshot = async (): Promise<void> => {
		if (screenshotInFlight) return;
		screenshotInFlight = true;
		try {
			const { screenshotDocument, screenshotPng } = await import('./screenshotSnapshot');
			const { canvas } = await screenshotDocument(document);
			const png = await screenshotPng(canvas);
			const stamp = new Date().toISOString().replace(/[:.]/g, '-');
			const fileName = `vibeos-screenshot-${stamp}.png`;
			try {
				await portalGuestFs.mkdir('/home/user/Pictures', { recursive: true });
				await portalGuestFs.writeFile('/home/user/Pictures/' + fileName, png);
			} catch {
				// Best-effort guest Pictures save; browser download still runs.
			}
			const blobBytes = new Uint8Array(png.byteLength);
			blobBytes.set(png);
			const blobUrl = URL.createObjectURL(new Blob([blobBytes], { type: 'image/png' }));
			const link = document.createElement('a');
			link.href = blobUrl;
			link.download = fileName;
			link.click();
			window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
		} catch (error) {
			console.error('Desktop screenshot failed', error);
		} finally {
			screenshotInFlight = false;
		}
	};
	const runXfceCommand = (argv: string[]): void => {
		switch(argv[0]){
			case 'xfce4-popup-applicationsmenu':
				if(root.dataset.nativeShell === 'native')runNative(argv);
				else setMenu(applicationMenu.hidden);
				break;
			case 'xfdesktop':
				if(argv[1] !== '--menu'){void runCommand(argv);break;}
				if(root.dataset.nativeShell === 'native')runNative(argv);
				else desktopMenus.showRoot(workarea.left + 16, workarea.top + 16);
				break;
			case 'xfce4-appfinder':
				if(nativeEnabled)runNative(argv);
				else launchApp('app-finder');
				break;
			case 'xfce4-screenshooter':
				if(root.dataset.nativeShell === 'native')runNative(argv);
				else void captureDesktopScreenshot();
				break;
			case 'xfce4-session-logout': session.showLogoutDialog(); break;
			case 'xflock4': session.run('lock-screen', false); break;
			case 'thunar':
				if(argv.length > 1)void runCommand(argv);
				else launchApp('file-manager');
				break;
			case 'xfce4-display-settings': openXfceSettings(api, 'display'); break;
			default: void runCommand(argv);
		}
	};
	// Super pressed and released with no other key between: Super+D, Super+Tab
	// and the other Super chords must not also open the menu
	let superAlone = false;
	// When a vibeBox VM window is active and owns keyboard input, let guest chords
	// (Alt+F4, Ctrl+A/C/V/X/Z/S/F, Shift+Arrows, etc.) pass straight to the VM instead of
	// being intercepted by xfwm4/xfce desktop bindings.
	const isVmKeyboardActive = (event: KeyboardEvent): boolean => {
		if(event.ctrlKey && event.altKey)return false;
		// Forward Meta+R (Windows Run dialog) to a focused VM instead of triggering host xfce4-appfinder.
		const isMetaR = event.metaKey && !event.ctrlKey && !event.altKey && (event.code === 'KeyR' || event.key.toLowerCase() === 'r');
		if(event.metaKey && !isMetaR)return false;
		const target = event.target;
		const blockedSelector = 'input, textarea, select, [contenteditable="true"], [role="menu"], .vibebox-dialog, .vibebox-menu-popup, .vo-xfce-shortcut-capture';
		if(target instanceof Element && target.closest(blockedSelector))return false;
		const active = document.activeElement;
		if(active instanceof Element && active.closest(blockedSelector))return false;
		if(target instanceof Element && target.closest('.vibebox-screen'))return true;
		if(active instanceof Element && active.closest('.vibebox-screen'))return true;
		const activeWin = windowsLayer.querySelector<HTMLElement>('.vo-window.vo-active');
		if(activeWin && activeWin.querySelector('.vibebox-screen'))return true;
		return false;
	};
	const desktopKeyDown = (event: KeyboardEvent): void => {
		if(document.pointerLockElement || isVmKeyboardActive(event)){superAlone = false;return;}
		const owner = keyboardGrabOwner();
		if(owner && owner !== 'cycle'){superAlone = false;return;}
		cycle.press(event);
		if(!event.repeat)superAlone = event.key === 'Meta' && !event.ctrlKey && !event.altKey && !event.shiftKey;
		if(event.defaultPrevented || windowsLayer.closest('[inert]'))return;
		// Super opens whichever shell is on screen. Under the native shell it
		// runs xfce4-popup-applicationsmenu when Super is released (the keyup
		// listener below); the legacy menu opens on the press, as before.
		if(event.key === 'Meta' && !event.ctrlKey && !event.altKey && !event.shiftKey && root.dataset.nativeShell !== 'native'){
			setMenu(applicationMenu.hidden);
			event.preventDefault();
			event.stopPropagation();
			return;
		}
		const target = event.target;
		if(target instanceof Element && target.closest('.vo-xfce-shortcut-capture'))return;
		// the cycle popup takes every key while it runs (a window menu Move or
		// Resize takes them in windowMoveResize.ts before they get here)
		if(cycle.isOpen()){
			if(cycle.keydown(event)){
				event.preventDefault();
				event.stopPropagation();
			}
			return;
		}
		if(event.repeat)return;
		// the xfwm4 bindings (Keyboard tab of xfwm4-settings) come first, as
		// xfwm4 grabs its keys before xfsettingsd's
		const xfwmAction = xfwmActionFor(event);
		if(xfwmAction && runXfwmAction(xfwmAction, event)){
			event.preventDefault();
			event.stopPropagation();
			return;
		}
		if(!xfwmAction && event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.key === 'F4'){
			const win = activeWindow();
			if(win){
				win.close();
				event.preventDefault();
				event.stopPropagation();
				return;
			}
		}
		const shortcuts = xfconf.getChannel('xfce4-keyboard-shortcuts');
		if(!shortcuts['/general/enabled'])return;
		const command = commandShortcutFor(event);
		if(command){
			runXfceCommand(command);
			event.preventDefault();
			event.stopPropagation();
			return;
		}
		// Do not resurrect a removed native default through the old HTML aliases.
		if(isDefaultCommandChord(event))return;
		const chord = shortcutFromEvent(event);
		if(!chord)return;
		let handled = true;
		if(chord === shortcuts['/commands/launch-terminal'])launchApp('terminal');
		else if(chord === shortcuts['/commands/launch-browser'])api.openBrowser();
		else if(chord === shortcuts['/commands/show-desktop'])toggleShowDesktop();
		else if(chord === shortcuts['/commands/close-window'])activeWindow()?.close();
		else if(chord === shortcuts['/commands/switch-window'])cycleWindow();
		else if(chord === shortcuts['/commands/maximize-window'])activeWindow()?.toggleMaximize();
		else if(chord === shortcuts['/commands/screenshot'])void captureDesktopScreenshot();
		else if(chord === shortcuts['/commands/next-workspace'] && workspaces.count() > 1)
			workspaces.activate((workspaces.active() + 1) % workspaces.count());
		else if(chord === shortcuts['/commands/custom/open-terminal'])launchApp('terminal');
		else if(chord === shortcuts['/commands/custom/open-browser'])api.openBrowser();
		else if(chord === shortcuts['/commands/custom/open-settings'])launchApp('settings-manager');
		else if(chord === shortcuts['/commands/custom/show-applications'])setMenu(applicationMenu.hidden);
		// the command an XFCE user binds for this: it asks the panel over D-Bus
		// to pop up its Whisker Menu, and fails with a message when none is added
		else if(chord === shortcuts['/commands/custom/show-whisker-menu'] && nativeEnabled)
			runNative(['xfce4-popup-whiskermenu']);
		else if(chord === shortcuts['/commands/custom/popup-applications-menu']){
			if(root.dataset.nativeShell === 'native')runNative(['xfce4-popup-applicationsmenu']);
			else setMenu(applicationMenu.hidden);
		}
		else if(chord === shortcuts['/commands/custom/desktop-menu'] && root.dataset.nativeShell === 'native')
			runNative(['xfdesktop', '--menu']);
		else if(chord === shortcuts['/commands/custom/window-close'])activeWindow()?.close();
		else if(chord === shortcuts['/commands/custom/window-minimize'])activeWindow()?.minimize();
		else if(chord === shortcuts['/commands/custom/window-maximize'])activeWindow()?.toggleMaximize();
		else if(chord === shortcuts['/commands/custom/window-cycle'])cycleWindow();
		else handled = false;
		if(handled){
			event.preventDefault();
			event.stopPropagation();
		}
	};
	// Super under the native shell. Upstream XFCE 4.20 binds no Super_L
	// (libxfce4ui's xfce4-keyboard-shortcuts.xml binds this command to
	// <Alt>F1); Super is vibeOS's binding, as it is for the legacy menu.
	const desktopKeyUp = (event: KeyboardEvent): void => {
		if(document.pointerLockElement){superAlone = false;return;}
		cycle.release(event);
		const owner = keyboardGrabOwner();
		if(owner && owner !== 'cycle'){superAlone = false;return;}
		if(cycle.keyup(event)){event.preventDefault();event.stopPropagation();return;}
		if(event.key !== 'Meta' || !superAlone)return;
		superAlone = false;
		if(root.dataset.nativeShell !== 'native' || windowsLayer.closest('[inert]'))return;
		// the Keyboard settings capture takes Super as a key, not a command
		if(event.target instanceof Element && event.target.closest('.vo-xfce-shortcut-capture'))return;
		runNative(['xfce4-popup-applicationsmenu']);
		event.preventDefault();
		event.stopPropagation();
	};
	document.addEventListener('keydown', desktopKeyDown, true);
	document.addEventListener('keyup', desktopKeyUp, true);
	window.addEventListener('blur', () => { superAlone = false; });
	setXfwmFrameKeys(event => event.type === 'keydown' ? desktopKeyDown(event) : desktopKeyUp(event));

	const onDesktopBackground = (target: EventTarget | null): boolean => target instanceof Element &&
		(target === root || target === windowsLayer || target === wallpaper) && !desktopMenus.contains(target);
	root.tabIndex = 0;
	root.setAttribute('aria-label', 'vibeOS desktop');
	root.addEventListener('contextmenu', (event) => {
		if(!(event.target instanceof Element))return;
		if(!onDesktopBackground(event.target))return;
		event.preventDefault();
		setMenu(false);
		desktopMenus.showRoot(event.clientX, event.clientY);
	});
	// Never expose the browser's default HTML context menu on desktop chrome,
	// except on editable text inputs so browser spellcheck/grammar suggestions work.
	document.addEventListener('contextmenu', (event) => {
		const target = event.target;
		if (
			target instanceof Element &&
			target.closest(
				'input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="button"]):not([type="submit"]):not([readonly]):not(:disabled), textarea:not([readonly]):not(:disabled), [contenteditable="true"]'
			)
		) {
			return;
		}
		event.preventDefault();
	});
	root.addEventListener('auxclick', (event) => {
		if(event.button !== 1 || !onDesktopBackground(event.target))return;
		event.preventDefault();
		setMenu(false);
		desktopMenus.showWindows(event.clientX, event.clientY);
	});
	root.addEventListener('keydown', (event) => {
		if(event.target !== root)return;
		if(event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10'))return;
		event.preventDefault();
		event.stopPropagation();
		setMenu(false);
		desktopMenus.showRoot(workarea.left + 16, workarea.top + 16);
	});
	document.addEventListener('pointerdown', (event) => {
		const target = event.target;
		if(!(target instanceof Element))return;
		if(!target.closest('.vo-application-menu, .vo-applications'))setMenu(false);
		if(!desktopMenus.contains(target))desktopMenus.dismiss();
		if(!panelMenus.contains(target))panelMenus.dismiss();
	});
	document.addEventListener('keydown', (event) => {
		if(!keyboardGrabOwner() && event.key === 'Escape') {
			const hadAppMenu = !applicationMenu.hidden;
			dismissMenus();
			if(hadAppMenu){
				event.preventDefault();
				activeWindow()?.focus();
			}
		}
	});
	let desktopResizeFrame = 0;
	window.addEventListener('resize', () => {
		cachedViewportWidth = window.innerWidth;
		if(desktopResizeFrame)return;
		desktopResizeFrame = requestAnimationFrame(() => {
			desktopResizeFrame = 0;
			syncMeasuredWorkareaFn();
			const vw = window.innerWidth;
			const vh = window.innerHeight;
			const nodes = [...windowsLayer.querySelectorAll<HTMLElement>('.vo-window')];
			const regular: Array<{element: HTMLElement; w: number; h: number; x: number; y: number}> = [];
			for(const element of nodes) {
				if(element.classList.contains('vo-xfwm-fullscreen') || element.classList.contains('vo-maximized') || isWindowInteractivelyMovingOrResizing(element))continue;
				regular.push({
					element,
					w: readLayoutPx(element, 'width', element.offsetWidth),
					h: readLayoutPx(element, 'height', element.offsetHeight),
					x: readLayoutPx(element, 'left', element.offsetLeft),
					y: readLayoutPx(element, 'top', element.offsetTop),
				});
			}
			for(const element of nodes) {
				if(element.classList.contains('vo-xfwm-fullscreen')){
					Object.assign(element.style, {width: vw + 'px', height: vh + 'px'});
				}else if(element.classList.contains('vo-maximized')){
					fillWorkarea(element);
				}
			}
			for(const item of regular) {
				positionInsideDesktop(item.element, item.w, item.h, item.x, item.y, true);
			}
		});
	});
	let lastClockMinuteKey = -1;
	const clockDateLine = document.createElement('span');
	clockDateLine.className = 'vo-clock-date';
	const clockTimeLine = document.createElement('span');
	clockTimeLine.className = 'vo-clock-time';
	clock.replaceChildren(clockDateLine, clockTimeLine);
	const weekdayFmt = new Intl.DateTimeFormat('en-GB', { weekday: 'long' });
	const monthFmt = new Intl.DateTimeFormat('en-GB', { month: 'long' });
	const refreshClock = () => {
		const now = new Date();
		const minuteKey =
			(((now.getFullYear() * 12 + now.getMonth()) * 31 + now.getDate()) * 24 + now.getHours()) * 60 +
			now.getMinutes();
		if (minuteKey === lastClockMinuteKey) return;
		lastClockMinuteKey = minuteKey;
		// clock-digital.h: the date "%Y-%m-%d" over the time "%R", and the
		// tooltip "%A %d %B %Y"
		const two = (value: number) => String(value).padStart(2, '0');
		const date = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
		const time = `${two(now.getHours())}:${two(now.getMinutes())}`;
		if (clockDateLine.textContent !== date) clockDateLine.textContent = date;
		if (clockTimeLine.textContent !== time) clockTimeLine.textContent = time;
		clock.dateTime = now.toISOString();
		const tooltip = `${weekdayFmt.format(now)} ${two(now.getDate())} ${monthFmt.format(now)} ${now.getFullYear()}`;
		if (clock.dataset.tooltip !== tooltip) {
			clock.dataset.tooltip = tooltip;
			clock.title = tooltip;
		}
	};
	refreshClock();
	window.setInterval(() => {
		if(document.hidden || root.dataset.nativeShell === 'native' || panel.hidden)return;
		refreshClock();
	}, 15000);
	document.addEventListener('visibilitychange', () => {
		if(!document.hidden && root.dataset.nativeShell !== 'native' && !panel.hidden)refreshClock();
	});
	const bootNativeShell = async (): Promise<void> => {
		try {
			// xfwm4-settings and the other dialogs write the session's xfconfd;
			// the bridge copies their xfwm4 channel to this window manager
			void import('./xfwmBridge').then(bridge => bridge.installXfwmBridge()).catch(() => {});
			// Start the native session and shell in parallel with installing and
			// syncing the applications folder. JS panel subscribes to garcon
			// updates; wasm shell processes still wait for appsSynced before spawn.
			const appsSynced = (async () => {
				const nativeApplications = await import('./nativeApplications');
				await nativeApplications.installNativeApplications(api);
				performance.mark('vibeos:shell-apps-installed');
				await vibeosAppsApi.synced();
				performance.mark('vibeos:shell-synced');
			})();
			const nativeSession = await import('./nativeSession');
			await Promise.all([
				nativeSession.startNativeShell(api, appsSynced),
				appsSynced,
			]);
		} catch(error) {
			console.error('vibeOS: native shell startup failed', error);
		}
	};
	// Pre-warm vibe-hot.wasm and vibe-core-mt.wasm / vibe-core.wasm during browser idle time
	// right after the desktop renders so the first VM launch skips WASM fetch and compilation.
	let vibeBoxWasmScheduled = false;
	const scheduleVibeBoxWasmWarm = (): void => {
		if(vibeBoxWasmScheduled)return;
		vibeBoxWasmScheduled = true;
		scheduleIdleAfterPaint(() => {
			void import('./vibebox/vmBootPrefetch')
				.then((mod) => mod.prewarmVibeBoxWasm())
				.catch(() => { vibeBoxWasmScheduled = false; });
		}, 3000, 800);
	};
	if(useNativeShell){
		window.addEventListener('vibeos:shell-native', scheduleVibeBoxWasmWarm, {once: true});
		window.addEventListener('vibeos:shell-ready', scheduleVibeBoxWasmWarm, {once: true});
		void bootNativeShell().finally(scheduleVibeBoxWasmWarm);
	}else{
		scheduleVibeBoxWasmWarm();
	}
	// an embedding host opens the desktop on its own tabs, not on the welcome screen
	if(!host){
		const startupParams = typeof location !== 'undefined' ? new URLSearchParams(location.search) : null;
		const startupApp = startupParams?.get('app')?.trim();
		const isStandalone = startupParams?.get('standalone') === '1';
		if(startupApp === 'roblox-studio' || startupApp === 'roblox-player'){
			root.dataset.standaloneApp = startupApp;
			if(isStandalone){
				root.classList.add('vo-standalone-app');
			}
			openVibeosApp(startupApp);
		}else{
			bootWelcome(api);
			if(!inVibeNativeHost){
				scheduleIdleAfterPaint(() => {
					mountDesktopSpotlight({
						host: root,
						openUrl: (url) => api.openBrowser(url),
					});
				}, 1200, 100);
			}
		}
	}
	return api;
}
