// vibeOS as the window manager of GTK Broadway toplevels
// (docs/GTK_WINDOW_MANAGER.md).
//
// A native runtime page (broadwayd.wasm, upstream broadway.js and the
// program workers) runs in a hidden same-origin frame. After broadway.js has
// loaded and before it spawns a program, the page calls
// window.parent.vibeosGtkWm.attach(window). From then on every GTK surface is
// a canvas in this document:
//
//  - a toplevel (dialogs included) is the content of a vibeOS window, so the
//    vibeOS frame, titlebar, taskbar entry, stacking and focus are the ones
//    of every other vibeOS window;
//  - a popup (menus, combo lists, tooltips: GDK_WINDOW_TEMP surfaces), an
//    unframed type hint (dock, splash, notification, drag icon) and a window
//    its program made undecorated (a panel plugin's popup window, such as the
//    clock's calendar) is an overlay at its root coordinates.
//
// The Broadway root is the vibeOS desktop area: root (0, 0) is the top left
// corner of the workarea and the screen size broadwayd reports to GDK is the
// workarea size, following viewport and panel changes.
//
// broadway.js stays the unmodified upstream file. It is a classic script, so
// its functions and variables are properties of the frame's window: attach ()
// replaces the surface commands (create, show, hide, delete, move and
// resize, transient parent) and the event position helpers, and feeds the
// canvases' DOM events to the upstream input handlers. Window manager
// requests that broadway.js has no message for go over a broadwayd manager
// stream of the vibeOS toplevel registry
// (wasm/xfce/xfw-broadway/broadway-toplevel-protocol.h): the registry tells
// the title, icon, state, type hint and modality of every toplevel, and its
// TOPLEVEL_ACTION request activates, closes and resizes them.
//
// Window identity: one page can run many programs (the vibeOS session,
// docs/VIBEOS_NATIVE_SESSION.md). Every registry entry names the broadwayd
// client connection that owns the toplevel and the pid and program name its
// GDK client published, so each managed window carries the identity of the
// program that owns its surface (taskbar group, fallback title and icon),
// resolved by the frame's identity callback (setGtkWmIdentity) when there is
// one.
import type { DesktopAPI, DesktopWindow } from './types';
import {tryGrabKeyboard} from './xfwmKeyboardGrab';
import { xfwmPlace, xfwmPlaceFrozen, frozenPlacementEnabled } from './xfwmBehavior';
import type { PanelInsets } from './xfceLayout';
import { xfconf } from './xfconf';
import { gtkClipboardKeys } from './clipboardPage';
import { cssCursorName, gtkCursorSettings, themedGtkCursor } from './gtkCursor';
import './gtkWm.css';

// the generic GTK icon (nativeGtkIcon in nativeGtk.ts)
const genericGtkIcon = 'apps/16/cs-windows.png';

// broadway-toplevel-protocol.h
const requestWatchToplevels = 0x7604;
const requestToplevelAction = 0x7605;
const replyToplevel = 0x7600;
const replyIcon = 0x7601;
const replyRemoved = 0x7602;
const replyStacking = 0x7603;
const actionActivate = 1;
const actionClose = 2;
const actionMinimize = 3;
const actionUnminimize = 4;
const actionUnmaximize = 6;
const actionMoveResize = 9;
const actionClearFocus = 12;
const stateMinimized = 1 << 1;
const stateMaximized = 1 << 2;
const stateModal = 1 << 18;
const stateSkipTaskbar = 1 << 4;
const stateSkipPager = 1 << 5;
const stateUrgent = 1 << 6;
// the program made the window undecorated (vibeos-gtk-frame.c publishes it):
// the clock plugin's calendar and the other panel plugin popups
// (xfce_panel_plugin_popup_window, a UTILITY window), the drop-down terminal
const stateUndecorated = 1 << 7;
// the window draws its own title bar and buttons (a GtkHeaderBar:
// xfce4-about, an XfceTitledDialog with gtk-dialogs-use-header): its vibeOS
// window has no titlebar, so there is one title bar, GTK's
const stateClientDecorated = 1 << 8;
// a panel that reserves the screen edge it touches (xfce4-panel's
// enable-struts with autohide off, published by vibeos-gtk-frame.c)
const stateStruts = 1 << 9;

// GdkWindowTypeHint values that get no vibeOS frame
const hintDesktop = 7;
const hintDock = 6;
const unframedHints = new Set([
	2, // MENU
	4, // SPLASHSCREEN
	hintDock,
	hintDesktop,
	8, // DROPDOWN_MENU
	9, // POPUP_MENU
	10, // TOOLTIP
	11, // NOTIFICATION
	12, // COMBO
	13, // DND
]);

interface Positions {
	rootX: number;
	rootY: number;
	winX: number;
	winY: number;
}

interface SurfaceCanvas extends HTMLCanvasElement {
	vibeosSnapshot?: (width: number, height: number, sample?: boolean) => Promise<ImageBitmap | null>;
	surface?: BroadwaySurface;
}

// the surface record of upstream broadway.js (cmdCreateSurface)
interface BroadwaySurface {
	id: number;
	x: number;
	y: number;
	width: number;
	height: number;
	isTemp: boolean;
	positioned: boolean;
	transientParent: number;
	visible: boolean;
	imageData: ImageData | null;
	bufferNeedsFullPaint?: boolean;
	cursorName?: string;
	cursorGeneration?: number;
	canvas: SurfaceCanvas;
	toplevelElement: HTMLElement;
}

interface BroadwayDaemon {
	_broadway_wasm_daemon_client_open(): number;
	_broadway_wasm_daemon_client_write(id: number, ptr: number, length: number): number;
	_broadway_wasm_daemon_client_read(id: number, ptr: number, max: number): number;
	_broadway_wasm_daemon_client_close(id: number): void;
	_broadway_wasm_browser_send(ptr: number, length: number): number;
	// 1 once for the toplevel a TOPLEVEL_ACTION ACTIVATE named, else 0;
	// absent from a broadwayd built before it (broadwayd-toplevels.inc.c)
	_broadway_wasm_toplevels_take_activation?(id: number): number;
}

// broadway-socket.js helpers
interface BroadwayHelpers {
	scratch(module: BroadwayDaemon): (bytes: Uint8Array) => number;
	readAll(module: BroadwayDaemon, read: (ptr: number, max: number) => number): { bytes: Uint8Array; closed: boolean };
}

interface DisplayManager {
	write(bytes: Uint8Array): void;
	close(): void;
}

interface DisplayReply {
	bytes: Uint8Array;
	closed: boolean;
	activated: number[];
}

// the globals of upstream broadway.js and the display host in the frame
interface BroadwayPage extends Window {
	surfaces: Record<number, BroadwaySurface | undefined>;
	stackingOrder: BroadwaySurface[];
	grab: { window: number | null; ownerEvents: boolean; implicit: boolean };
	lastX: number;
	lastY: number;
	lastState: number;
	realWindowWithMouse: number;
	windowWithMouse: number;
	active: boolean;
	inputSocket: unknown;
	sendInput(cmd: string, args: number[]): void;
	sendConfigureNotify(surface: BroadwaySurface): void;
	resizeCanvas(canvas: HTMLCanvasElement, width: number, height: number): void;
	restackWindows(): void;
	doUngrab(): void;
	updateForEvent(event: UIEvent): void;
	getEffectiveEventTarget(id: number): number;
	getPositionsFromAbsCoord(x: number, y: number, relativeId: number): Positions;
	getPositionsFromEvent(event: MouseEvent, relativeId: number): Positions;
	cmdCreateSurface(id: number, x: number, y: number, width: number, height: number, isTemp: boolean): void;
	cmdShowSurface(id: number): void;
	cmdHideSurface(id: number): void;
	cmdDeleteSurface(id: number): void;
	cmdMoveResizeSurface(
		id: number,
		hasPos: number,
		x: number,
		y: number,
		hasSize: number,
		width: number,
		height: number
	): void;
	cmdSetTransientFor(id: number, parentId: number): void;
	cmdPutBuffer(id: number, width: number, height: number, compressed: Uint8Array): void;
	cmdSetCursor?(id: number, kind: number, width: number, height: number, xhot: number, yhot: number, scale: number, data: Uint8Array): void;
	onMouseMove(event: MouseEvent): boolean | void;
	onMouseOver(event: MouseEvent): boolean | void;
	onMouseOut(event: MouseEvent): boolean | void;
	onMouseDown(event: MouseEvent): boolean | void;
	onMouseUp(event: MouseEvent): boolean | void;
	onKeyDown(event: KeyboardEvent): boolean;
	onKeyPress(event: KeyboardEvent): boolean;
	onKeyUp(event: KeyboardEvent): boolean;
	start(): void;
	// broadway-split.js: moves broadwayd's output to the clients and broadway.js
	vibeosSplitFlush?: () => void;
	vibeosDaemon?: BroadwayDaemon;
	vibeosDisplay?: { openManager(onData: (reply: DisplayReply) => void): DisplayManager };
	vibeosBroadway?: BroadwayHelpers;
}

export interface GtkWmAttachOptions {
	// the application's vibeOS id (taskbar grouping), its fallback title and icon
	appId?: string;
	title?: string;
	icon?: string;
	// the identity of the program that owns a toplevel, when the page runs
	// several programs; null keeps the page's appId, title and icon
	identify?: GtkWmIdentify;
}

// who owns a toplevel, from broadwayd's toplevel registry
export interface GtkWmOwner {
	// broadwayd's id of the client connection that owns the toplevel (its
	// own counter, not the page's stream ids)
	clientId: number;
	// what the owning GDK client published: getpid () (in a vibeOS process
	// kernel, the kernel's pid), g_get_prgname () and the program class
	pid: number;
	appName: string;
	className: string;
}

export interface GtkWmIdentity {
	appId: string;
	desktopId?: string;
	title: string;
	icon: string;
	// the program and process that own the window, when known
	program?: string;
	pid?: number;
}

export type GtkWmIdentify = (owner: GtkWmOwner) => GtkWmIdentity | null;

// identity callbacks of runtime frames, set by the module that creates the
// frame before the page attaches
const frameIdentities = new WeakMap<Element, GtkWmIdentify>();
export function setGtkWmIdentity(frame: Element, identify: GtkWmIdentify): void {
	frameIdentities.set(frame, identify);
}

export interface GtkWmWindowInfo {
	id: number;
	windowId: string;
	// the identity the window carries (GtkWmIdentity)
	appId: string;
	program: string;
	pid: number;
	title: string;
	x: number;
	y: number;
	width: number;
	height: number;
	modal: boolean;
	transientFor: number;
	minimized: boolean;
}

export interface GtkWmOverlayInfo {
	id: number;
	x: number;
	y: number;
	width: number;
	height: number;
	visible: boolean;
	// the native shell surface, when this is xfce4-panel or xfdesktop
	shell?: 'panel' | 'desktop';
	program?: string;
}

export interface GtkWmShellSurfaceInfo {
	id: number;
	kind: 'panel' | 'desktop';
	program: 'xfce4-panel' | 'xfdesktop';
	canvas: HTMLCanvasElement;
	x: number;
	y: number;
	width: number;
	height: number;
	mapped: boolean;
	// the panel reserves the screen edge it touches ("Reserve space on
	// borders" on, autohide off): the workarea leaves its geometry out
	struts: boolean;
}

export interface GtkWmSession {
	appId: string;
	windows: GtkWmWindowInfo[];
	overlays: GtkWmOverlayInfo[];
	// the root (screen) size last sent to broadwayd
	root: { width: number; height: number };
}

export type GtkWmPick =
	| { kind: 'gtk'; surfaceId: number; windowId: string }
	| { kind: 'html'; windowId: string }
	| null;

// window.vibeosGtkWm, what a runtime page in a frame calls
export interface GtkWindowManager {
	version: 1;
	attach(page: Window, options?: GtkWmAttachOptions): void;
	detach(page: Window): void;
	// activates the topmost window with this vibeOS application id, in any
	// attached page; false when there is none
	activate(appId: string): boolean;
	sessions(): GtkWmSession[];
	// A single crosshair selection, without activating the selected client.
	pickWindow(signal?: AbortSignal): Promise<GtkWmPick>;
}

declare global {
	interface Window {
		vibeosGtkWm?: GtkWindowManager;
	}
}

interface GtkWmHost {
	api: DesktopAPI;
	root: HTMLElement;
	windowsLayer: HTMLElement;
	workarea: () => PanelInsets;
	// a native shell owns the whole viewport, not the legacy panel workarea
	displayArea?: () => PanelInsets;
	shellSurface?: (surface: GtkWmShellSurfaceInfo) => void;
}

interface RegistryEntry {
	title: string;
	state: number;
	typeHint: number;
	transientFor: number;
	icon: string;
	clientId: number;
	pid: number;
	appName: string;
	className: string;
}

interface Geometry {
	x: number;
	y: number;
	width: number;
	height: number;
}

interface FramedSurface {
	surface: BroadwaySurface;
	win: DesktopWindow;
	holder: HTMLDivElement;
	// set when GTK destroyed or hid the window: the vibeOS close goes through
	allowClose: boolean;
	identity: GtkWmIdentity;
	// whether the identity came from the owner (not the page's default)
	identified: boolean;
	// MOVE_RESIZE requests GTK has not answered yet, oldest first
	pending: Geometry[];
	syncFrame: number;
	cleanup: () => void;
}

// broadwayd puts a toplevel created at (0, 0), GTK's "no position", at
// (100, 100) (broadway-server.c, broadway_server_new_window). vibeOS places
// such windows as xfwm4 places windows that asked for no position.
const broadwaydDefault = 100;

const sameGeometry = (a: Geometry, b: Geometry): boolean =>
	a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

class GtkWmRuntime {
	private readonly page: BroadwayPage;
	private readonly host: GtkWmHost;
	private readonly appId: string;
	private readonly title: string;
	private readonly icon: string;
	private readonly identify: GtkWmIdentify | null;
	private readonly daemon: BroadwayDaemon | null;
	private readonly helpers: BroadwayHelpers | null;
	private readonly toHeap: ((bytes: Uint8Array) => number) | null;
	private readonly stream: number;
	private readonly displayManager: DisplayManager | null;
	private readonly framed = new Map<number, FramedSurface>();
	private readonly overlays = new Set<number>();
	private readonly registry = new Map<number, RegistryEntry>();
	private readonly overlay: HTMLDivElement;
	private readonly underlay: HTMLDivElement;
	private readonly restores: Array<() => void> = [];
	private readonly blockedButtons = new Set<number>();
	private replyBuffer = new Uint8Array(0);
	private serial = 0;
	private focusedId = -1;
	private focusSyncQueued = false;
	private drainQueued = false;
	private flushQueued = false;
	private rootSize = { width: 0, height: 0 };
	// device pixels per logical pixel that GDK draws surfaces at (the screen
	// scale in broadway-toplevel-protocol.h)
	private scale = 1;
	private detached = false;
	private readonly timer: number;

	constructor(page: BroadwayPage, host: GtkWmHost, options: GtkWmAttachOptions) {
		const daemon = page.vibeosDaemon;
		const helpers = page.vibeosBroadway;
		if (page.vibeosDisplay == null && (daemon == null || helpers == null))
			throw new Error('vibeosGtkWm.attach: the page has no broadwayd (load broadway-split.js first)');
		if (typeof page.cmdCreateSurface !== 'function')
			throw new Error('vibeosGtkWm.attach: broadway.js is not loaded');
		if (page.vibeosDisplay == null && typeof page.vibeosSplitFlush !== 'function')
			throw new Error('vibeosGtkWm.attach: broadway-split.js has no vibeosSplitFlush (an older runtime copy)');
		this.page = page;
		this.host = host;
		this.daemon = daemon ?? null;
		this.helpers = helpers ?? null;
		this.appId = options.appId ?? 'gtk';
		this.title = options.title ?? 'GTK';
		this.icon = options.icon ?? genericGtkIcon;
		this.identify = options.identify ?? null;
		this.toHeap = helpers && daemon ? helpers.scratch(daemon) : null;
		this.stream = daemon ? daemon._broadway_wasm_daemon_client_open() : -1;
		if (page.vibeosDisplay == null && this.stream < 0) throw new Error(`vibeosGtkWm.attach: broadwayd refused a manager stream (${this.stream})`);

		this.overlay = document.createElement('div');
		this.overlay.className = 'vo-gtk-overlay';
		this.underlay = document.createElement('div');
		this.underlay.className = 'vo-gtk-overlay vo-gtk-underlay';
		host.root.append(this.overlay);
		host.windowsLayer.before(this.underlay);

		this.wrapDaemon();
		this.wrapBroadway();
		this.listenDocument();
		this.displayManager = page.vibeosDisplay?.openManager((reply) => this.receiveRegistry(reply, new Set(reply.activated))) ?? null;
		this.request(requestWatchToplevels, [1]);
		this.layoutChanged();
		// broadwayd answers synchronously inside the writes wrapped above; the
		// timer only covers bytes that arrive some other way
		this.timer = window.setInterval(() => {
			if (document.hidden) return;
			this.drain();
			// the registry only reports on change, and a panel menu is an
			// unlisted temp surface that never changes it, so re-request while
			// one is up to keep the keyboard on the panel
			if (this.panelPopupOpen()) this.request(requestWatchToplevels, [1]);
		}, 250);
		const onVisibility = () => {
			if (!document.hidden && !this.detached) this.drain();
		};
		document.addEventListener('visibilitychange', onVisibility);
		this.restores.push(() => document.removeEventListener('visibilitychange', onVisibility));
		page.addEventListener('pagehide', () => this.detach());
	}

	// the vibeOS root origin in viewport coordinates and the root size
	private origin(): { x: number; y: number } {
		const area = this.host.displayArea?.() ?? this.host.workarea();
		return { x: area.left, y: area.top };
	}

	private screen(): { width: number; height: number } {
		const area = this.host.displayArea?.() ?? this.host.workarea();
		return {
			width: Math.max(1, window.innerWidth - area.left - area.right),
			height: Math.max(1, window.innerHeight - area.top - area.bottom),
		};
	}

	// 1 or 2, never more: a 3x surface costs 9 times the memory and encoding
	// time of a 1x one in a browser tab. A fractional ratio rounds (1.25 to 1,
	// 1.5 to 2), so a slightly zoomed page does not quadruple every surface.
	private screenScale(): number {
		if (!xfconf.getProperty('xsettings', '/Vibeos/RenderAtScreenResolution')) return 1;
		return Math.min(2, Math.max(1, Math.round(window.devicePixelRatio || 1)));
	}

	layoutChanged(): void {
		if (this.detached) return;
		const origin = this.origin();
		const size = this.screen();
		const scale = this.screenScale();
		for (const layer of [this.overlay, this.underlay]) {
			layer.style.left = `${origin.x}px`;
			layer.style.top = `${origin.y}px`;
			layer.style.width = `${size.width}px`;
			layer.style.height = `${size.height}px`;
		}
		if (size.width !== this.rootSize.width || size.height !== this.rootSize.height || scale !== this.scale) {
			this.rootSize = size;
			this.scale = scale;
			// the patched broadwayd reads the third value as the screen scale
			this.page.sendInput('d', [size.width, size.height, scale]);
		}
		for (const entry of this.framed.values()) this.scheduleSync(entry);
	}

	// ---- the registry stream ----

	private request(type: number, payload: number[]): void {
		const bytes = new Uint8Array(12 + payload.length * 4);
		const view = new DataView(bytes.buffer);
		view.setUint32(0, bytes.length, true);
		view.setUint32(4, ++this.serial, true);
		view.setUint32(8, type, true);
		payload.forEach((value, i) => view.setInt32(12 + i * 4, value | 0, true));
		if (this.displayManager) {
			this.displayManager.write(bytes);
			return;
		}
		if (this.toHeap == null || this.writeStream(this.stream, this.toHeap(bytes), bytes.length) < 0)
			throw new Error('vibeosGtkWm: write to broadwayd failed');
		// what broadwayd sent the owning client (a WM_REQUEST, a
		// DELETE_NOTIFY) and broadway.js (a raise) leaves the page in the
		// split's drain, after the current command
		this.flushQueued = true;
		this.drainSoon();
	}

	private writeStream: (id: number, ptr: number, length: number) => number = () => -1;

	private action(id: number, action: number, x = 0, y = 0, width = 0, height = 0): void {
		if (this.detached) return;
		this.request(requestToplevelAction, [id, action, x, y, width, height]);
	}

	private drainSoon(): void {
		if (this.drainQueued) return;
		this.drainQueued = true;
		queueMicrotask(() => {
			this.drainQueued = false;
			if (this.flushQueued && !this.detached) {
				this.flushQueued = false;
				this.page.vibeosSplitFlush?.();
			}
			this.drain();
		});
	}

	private drain(): void {
		const daemon = this.daemon;
		if (this.detached || daemon == null || this.helpers == null) return;
		this.receiveRegistry(this.helpers.readAll(daemon, (ptr, max) =>
			daemon._broadway_wasm_daemon_client_read(this.stream, ptr, max)
		));
	}

	private receiveRegistry(got: { bytes: Uint8Array; closed: boolean }, activated = new Set<number>()): void {
		if (this.detached) return;
		if (got.bytes.length > 0) {
			const all = new Uint8Array(this.replyBuffer.length + got.bytes.length);
			all.set(this.replyBuffer);
			all.set(got.bytes, this.replyBuffer.length);
			let at = 0;
			const view = new DataView(all.buffer);
			while (all.length - at >= 12) {
				const size = view.getUint32(at, true);
				if (size < 12) {
					console.error(`vibeosGtkWm: bad reply size ${size}`);
					at = all.length;
					break;
				}
				if (all.length - at < size) break;
				this.reply(new DataView(all.buffer, at, size), all.subarray(at, at + size), activated);
				at += size;
			}
			this.replyBuffer = all.slice(at);
		}
		if (got.closed) this.detach();
	}

	private reply(view: DataView, bytes: Uint8Array, activated: Set<number>): void {
		const type = view.getUint32(8, true);
		const u32 = (offset: number) => view.getUint32(offset, true);
		const i32 = (offset: number) => view.getInt32(offset, true);
		switch (type) {
			case replyToplevel: {
				const id = u32(12);
				// title NUL app id NUL class NUL
				const titleLength = u32(56);
				const appLength = u32(60);
				const classLength = u32(64);
				const text = (at: number, length: number) =>
					new TextDecoder().decode(
						bytes.subarray(Math.min(at, bytes.length), Math.min(at + length, bytes.length))
					);
				const previous = this.registry.get(id);
				const entry: RegistryEntry = {
					title: text(68, titleLength),
					state: u32(24),
					typeHint: u32(28),
					transientFor: i32(32),
					icon: previous?.icon ?? '',
					clientId: u32(16),
					pid: u32(20),
					appName: text(68 + titleLength + 1, appLength),
					className: text(68 + titleLength + 1 + appLength + 1, classLength),
				};
				this.registry.set(id, entry);
				this.applyRegistry(id, entry, previous);
				break;
			}
			case replyIcon: {
				const id = u32(12);
				const width = u32(16);
				const height = u32(20);
				const entry = this.registry.get(id);
				if (entry == null || width === 0 || height === 0 || bytes.length < 24 + width * height * 4) break;
				const canvas = document.createElement('canvas');
				canvas.width = width;
				canvas.height = height;
				const context = canvas.getContext('2d');
				if (context == null) break;
				const pixels = new ImageData(width, height);
				pixels.data.set(bytes.subarray(24, 24 + width * height * 4));
				context.putImageData(pixels, 0, 0);
				entry.icon = canvas.toDataURL('image/png');
				this.framed.get(id)?.win.setIcon(entry.icon);
				break;
			}
			case replyRemoved:
				// a hidden toplevel is removed as well; the surface commands own
				// the windows, so the entry stays for the next show
				break;
			case replyStacking: {
				const active = i32(12);
				const changed = active !== this.focusedId;
				this.focusedId = active;
				const requested = active > 0 && (activated.delete(active) || this.daemon?._broadway_wasm_toplevels_take_activation?.(active) === 1);
				if (changed || requested) this.followFocus(active, requested);
				// the daemon reports 0 while a menu or popup holds the keys
				// (broadway_server_toplevel_focused). The key still has to be
				// typed into a GTK canvas, and the DOM focus may be on an HTML
				// window; broadwayd then delivers it to the menu.
				if (active === 0 && this.panelPopupOpen()) this.focusShell('panel', false);
				break;
			}
			default:
				// events (type 0) and the end of the snapshot
				break;
		}
	}

	private applyRegistry(id: number, entry: RegistryEntry, previous: RegistryEntry | undefined): void {
		// the panel's "Reserve space on borders" or autohide changed
		const overlay = this.overlays.has(id) ? this.page.surfaces[id] : undefined;
		if (overlay != null && ((entry.state ^ (previous?.state ?? 0)) & stateStruts) !== 0)
			this.publishShell(overlay, overlay.visible);
		const framed = this.framed.get(id);
		if (framed == null) return;
		// the owner was not known when the window opened
		if (!framed.identified || !framed.identity.pid) {
			const identity = this.identityOf(id);
			if (identity) this.applyIdentity(framed, identity);
		}
		this.applyWindowMetadata(framed.win.element, entry);
		if (entry.title && entry.title !== previous?.title) framed.win.setTitle(entry.title);
		framed.win.setModal((entry.state & stateModal) !== 0);
		// the application maximized or unmaximized its window
		const maximized = (entry.state & stateMaximized) !== 0;
		const wasMaximized = previous != null && (previous.state & stateMaximized) !== 0;
		if (maximized !== wasMaximized && maximized !== framed.win.isMaximized()) framed.win.toggleMaximize();
		const parent = this.framed.get(entry.transientFor);
		if (parent) framed.win.setTransientFor(parent.win);
	}

	private applyWindowMetadata(element: HTMLElement, entry: RegistryEntry): void {
		element.dataset.gtkMinimized = String((entry.state & stateMinimized) !== 0);
		element.dataset.gtkSkipTaskbar = String((entry.state & stateSkipTaskbar) !== 0);
		element.dataset.gtkSkipPager = String((entry.state & stateSkipPager) !== 0);
		element.dataset.gtkUrgent = String((entry.state & stateUrgent) !== 0);
		if (entry.pid > 0) element.dataset.gtkPid = String(entry.pid);
		else delete element.dataset.gtkPid;
	}

	// the identity of the program that owns toplevel ID; null until the
	// registry has the toplevel or when the page has no identity callback
	private identityOf(id: number): GtkWmIdentity | null {
		const entry = this.registry.get(id);
		if (this.identify == null || entry == null) return null;
		try {
			return this.identify({
				clientId: entry.clientId,
				pid: entry.pid,
				appName: entry.appName,
				className: entry.className,
			});
		} catch (error) {
			console.error('vibeosGtkWm: identity callback failed', error);
			return null;
		}
	}

	private applyIdentity(framed: FramedSurface, identity: GtkWmIdentity): void {
		const element = framed.win.element;
		framed.identified = true;
		const previous = framed.identity;
		framed.identity = identity;
		element.dataset.gtkApp = identity.appId;
		if (identity.program) element.dataset.gtkProgram = identity.program;
		else delete element.dataset.gtkProgram;
		if (identity.pid) element.dataset.gtkPid = String(identity.pid);
		if (identity.appId !== previous.appId || identity.desktopId !== previous.desktopId || identity.program !== previous.program)
			framed.win.setAppId(identity.appId, {desktopId: identity.desktopId, program: identity.program});
		const entry = this.registry.get(framed.surface.id);
		if (!entry?.title && identity.title !== previous.title) framed.win.setTitle(identity.title);
		if (!entry?.icon && identity.icon !== previous.icon) framed.win.setIcon(identity.icon);
	}

	// A passive temporary surface (e.g. a dock tooltip) does not own keys.
	// Broadway explicit grabs identify interactive GTK menus. In particular
	// a JS client has no focused Broadway toplevel, so active=0 by itself
	// cannot distinguish an open panel menu from a hovered tooltip.
	private panelPopupOpen(): boolean {
		const grab = this.page.grab;
		if (grab.window == null || grab.implicit) return false;
		const panelUp = [...this.overlays].some((id) => this.page.surfaces[id]?.canvas.dataset.gtkShell === 'panel');
		if (!panelUp) return false;
		return Object.values(this.page.surfaces).some((surface) => surface?.isTemp && surface.visible);
	}

	private focusShell(kind: 'panel' | 'desktop', claim: boolean): void {
		for (const id of this.overlays) {
			const surface = this.page.surfaces[id];
			if (surface?.canvas.dataset.gtkShell !== kind || surface.canvas.tabIndex !== -1) continue;
			if (document.activeElement !== surface.canvas) surface.canvas.focus({ preventScroll: true });
			// a dock does not take focus from a click. Claim it only when no
			// menu is up; a menu is the focused window and must stay that way.
			if (claim && this.focusedId !== id) this.action(id, actionActivate);
			return;
		}
	}

	// broadwayd moved the keyboard focus (a click, a new window, an
	// application's gtk_window_present): the vibeOS window follows when the
	// active vibeOS window is one of this runtime's or there is none. A
	// focus change a TOPLEVEL_ACTION ACTIVATE asked for (the tasklist,
	// Docklike) is a pager's _NET_ACTIVE_WINDOW and is followed over an HTML
	// window too: without that, Mousepad's tasklist button did nothing while
	// vibeBrowser was active, and the next click minimized Mousepad.
	private followFocus(id: number, requested = false): void {
		if (!document.hasFocus()) {
			this.scheduleFocusSync();
			return;
		}
		const target = this.framed.get(id);
		if (target == null) return;
		if (target.win.element.classList.contains('vo-active')) {
			// broadwayd reported no focused toplevel (a menu or popup had the
			// focus, and focusShell gave the panel canvas the keyboard for it)
			// and the focus is back on the window. Without this the panel
			// canvas kept the DOM focus: right after xfce4-appfinder's window
			// maps broadwayd reports 0 for a moment, so xfrun4 was active
			// with the keyboard on the panel.
			const focused = document.activeElement;
			if (focused instanceof HTMLCanvasElement && focused.dataset.gtkShell != null)
				target.holder.focus({ preventScroll: true });
			return;
		}
		const active = this.host.windowsLayer.querySelector<HTMLElement>('.vo-window.vo-active:not([hidden])');
		const ours = active == null || [...this.framed.values()].some((entry) => entry.win.element === active);
		if (ours || requested) target.win.focus();
	}

	// ---- broadway.js ----

	private wrapDaemon(): void {
		const daemon = this.daemon;
		if (daemon == null) return;
		const write = daemon._broadway_wasm_daemon_client_write;
		const send = daemon._broadway_wasm_browser_send;
		this.writeStream = write.bind(daemon);
		daemon._broadway_wasm_daemon_client_write = (id, ptr, length) => {
			const result = write.call(daemon, id, ptr, length);
			this.drainSoon();
			return result;
		};
		daemon._broadway_wasm_browser_send = (ptr, length) => {
			const result = send.call(daemon, ptr, length);
			this.drainSoon();
			return result;
		};
		this.restores.push(() => {
			daemon._broadway_wasm_daemon_client_write = write;
			daemon._broadway_wasm_browser_send = send;
		});
	}

	private replace<K extends keyof BroadwayPage>(name: K, value: BroadwayPage[K]): BroadwayPage[K] {
		const page = this.page;
		const original = page[name];
		page[name] = value;
		this.restores.push(() => {
			page[name] = original;
		});
		return original;
	}

	private applyNamedCursor(surface: BroadwaySurface): void {
		const name = surface.cursorName;
		if (name === undefined) return;
		const generation = (surface.cursorGeneration ?? 0) + 1;
		surface.cursorGeneration = generation;
		surface.canvas.style.cursor = cssCursorName(name);
		void themedGtkCursor(name, gtkCursorSettings()).then((value) => {
			if (!this.detached && this.page.surfaces[surface.id] === surface &&
				surface.cursorGeneration === generation && surface.cursorName === name)
				surface.canvas.style.cursor = value;
		});
	}

	private refreshNamedCursors(): void {
		for (const surface of Object.values(this.page.surfaces))
			if (surface) this.applyNamedCursor(surface);
	}

	private wrapBroadway(): void {
		const page = this.page;
		const originalSetTransient = page.cmdSetTransientFor;
		const originalRestack = page.restackWindows;
		this.replace('restackWindows', () => {
			this.keepPlugsAbovePanels();
			originalRestack();
		});
		this.replace('cmdCreateSurface', (id, x, y, width, height, isTemp) =>
			this.createSurface(id, x, y, width, height, isTemp)
		);
		this.replace('cmdShowSurface', (id) => this.showSurface(id));
		this.replace('cmdHideSurface', (id) => this.hideSurface(id));
		this.replace('cmdDeleteSurface', (id) => this.deleteSurface(id));
		this.replace('cmdMoveResizeSurface', (id, hasPos, x, y, hasSize, width, height) =>
			this.moveResizeSurface(id, hasPos !== 0, x, y, hasSize !== 0, width, height)
		);
		// a buffer has GDK's surface size in device pixels, which differs from
		// the backing store after a resize or a scale change (upstream
		// broadway.js assumes they are equal). The canvas's CSS size stays the
		// window's logical size.
		const originalPutBuffer = page.cmdPutBuffer;
		this.replace('cmdPutBuffer', (id, width, height, compressed) => {
			const surface = page.surfaces[id];
			const canvas = surface?.canvas;
			if (surface != null && canvas != null && (canvas.width !== width || canvas.height !== height)) {
				canvas.width = width;
				canvas.height = height;
				surface.bufferNeedsFullPaint = true;
			}
			originalPutBuffer(id, width, height, compressed);
		});
		const originalSetCursor = page.cmdSetCursor;
		if (originalSetCursor) this.replace('cmdSetCursor', (id, kind, width, height, xhot, yhot, scale, data) => {
			const surface = page.surfaces[id];
			if (!surface) return;
			if (kind === 0) {
				surface.cursorName = new TextDecoder().decode(data);
				this.applyNamedCursor(surface);
			} else {
				surface.cursorName = undefined;
				surface.cursorGeneration = (surface.cursorGeneration ?? 0) + 1;
				originalSetCursor(id, kind, width, height, xhot, yhot, scale, data);
			}
		});

		this.replace('cmdSetTransientFor', (id, parentId) => {
			originalSetTransient(id, parentId);
			const child = this.framed.get(id);
			const parent = this.framed.get(parentId);
			if (child) child.win.setTransientFor(parent?.win ?? null);
		});
		// positions relative to the vibeOS root, not to the frame's page
		this.replace('getPositionsFromEvent', (event, relativeId) => {
			const origin = this.origin();
			const positions = page.getPositionsFromAbsCoord(
				Math.round(event.clientX - origin.x),
				Math.round(event.clientY - origin.y),
				relativeId
			);
			page.lastX = positions.rootX;
			page.lastY = positions.rootY;
			return positions;
		});
		// broadway-socket.js runs start () once the socket opens: report the
		// vibeOS root size, not the hidden frame's
		this.replace('start', () => {
			this.rootSize = { width: 0, height: 0 };
			this.layoutChanged();
		});
		page.onresize = null;
		// the socket may already be open (start () ran with the frame's size)
		if (page.active) this.rootSize = { width: 0, height: 0 };
	}

	private createSurface(id: number, x: number, y: number, width: number, height: number, isTemp: boolean): void {
		const page = this.page;
		const canvas: SurfaceCanvas = document.createElement('canvas');
		canvas.width = width * this.scale;
		canvas.height = height * this.scale;
		canvas.style.width = `${width}px`;
		canvas.style.height = `${height}px`;
		canvas.className = 'vo-gtk-surface';
		// popup_opacity and show_popup_shadow apply to temp surfaces (desktop.css)
		if (isTemp) canvas.dataset.gtkTemp = 'true';
		const surface: BroadwaySurface = {
			id,
			x,
			y,
			width,
			height,
			isTemp,
			positioned: isTemp,
			transientParent: 0,
			visible: false,
			imageData: null,
			cursorName: 'default',
			canvas,
			toplevelElement: canvas,
		};
		canvas.surface = surface;
		canvas.style.visibility = 'hidden';
		this.listenCanvas(canvas);
		page.surfaces[id] = surface;
		this.applyNamedCursor(surface);
		page.stackingOrder.push(surface);
		page.sendConfigureNotify(surface);
	}

	private unframed(surface: BroadwaySurface): boolean {
		if (surface.isTemp) return true;
		const entry = this.registry.get(surface.id);
		return entry != null && (unframedHints.has(entry.typeHint) || (entry.state & stateUndecorated) !== 0);
	}

	// a dock window of this program: xfce4-panel's panels, or wrapper-2.0's
	// plug of an external panel plugin (Docklike)
	private isDockOf(surface: BroadwaySurface, program: string): boolean {
		const registry = this.registry.get(surface.id);
		if (registry?.typeHint !== hintDock) return false;
		return (this.identityOf(surface.id)?.program ?? registry.appName) === program;
	}

	// The plug of an external plugin covers the plugin's slot in the panel
	// (the Broadway port of upstream's Wayland wrapper, which puts it in the
	// layer above the panel). GTK raises the panel when it shows or presents
	// it, which would hide the plug, so every plug below the top panel moves
	// to just above it; menus and popups above the panel stay above.
	private keepPlugsAbovePanels(): void {
		const order = this.page.stackingOrder;
		const topPanel = () => {
			for (let i = order.length - 1; i >= 0; i--) if (this.isDockOf(order[i], 'xfce4-panel')) return i;
			return -1;
		};
		const top = topPanel();
		if (top < 0) return;
		const plugs = order.filter((surface, index) => index < top && this.isDockOf(surface, 'wrapper-2.0'));
		if (plugs.length === 0) return;
		for (const plug of plugs) order.splice(order.indexOf(plug), 1);
		order.splice(topPanel() + 1, 0, ...plugs);
	}

	private shellSurface(surface: BroadwaySurface, mapped: boolean): GtkWmShellSurfaceInfo | null {
		const registry = this.registry.get(surface.id);
		const program = this.identityOf(surface.id)?.program ?? registry?.appName;
		let kind: 'panel' | 'desktop';
		if (program === 'xfce4-panel' && registry?.typeHint === hintDock) kind = 'panel';
		else if (program === 'xfdesktop' && registry?.typeHint === hintDesktop) kind = 'desktop';
		else return null;
		return {
			id: surface.id,
			kind,
			program,
			canvas: surface.canvas,
			x: surface.x,
			y: surface.y,
			width: surface.width,
			height: surface.height,
			mapped,
			struts: kind === 'panel' && ((registry?.state ?? 0) & stateStruts) !== 0,
		};
	}

	private publishShell(surface: BroadwaySurface, mapped: boolean): void {
		const info = this.shellSurface(surface, mapped);
		if (info) this.host.shellSurface?.(info);
	}

	private showSurface(id: number): void {
		const page = this.page;
		const surface = page.surfaces[id];
		if (surface == null || surface.visible) return;
		surface.visible = true;
		// what GDK published before mapping (type hint, title, modality)
		this.drain();
		const existing = this.framed.get(id);
		if (existing) {
			// deiconified
			existing.surface.canvas.style.visibility = 'visible';
			if (existing.win.element.hidden) existing.win.focus();
			return;
		}
		if (this.unframed(surface)) {
			const hint = this.registry.get(id)?.typeHint;
			const layer = hint === hintDesktop ? this.underlay : this.overlay;
			// Broadway's temporary windows are override-redirect menus and
			// tooltips. Desktop surfaces and external plugin plugs are not
			// independent shadow-casting windows.
			const program = this.identityOf(id)?.program ?? this.registry.get(id)?.appName;
			surface.canvas.dataset.gtkCompositor = hint === hintDesktop || program === 'wrapper-2.0' || hint === 11
				? 'none'
				: hint === hintDock ? 'dock' : surface.isTemp ? 'popup' : 'frame';
			this.overlays.add(id);
			const shell = this.shellSurface(surface, true);
			if (shell) {
				surface.canvas.dataset.gtkShell = shell.kind;
				surface.canvas.dataset.gtkProgram = shell.program;
				this.host.shellSurface?.(shell);
				// the panel and desktop take the keyboard like a framed window's
				// holder does: broadwayd only forwards keys to its focused window
				// from the element that has the DOM focus. The canvas is not
				// focusable on its own, so Super and the menu keys never reached
				// xfce4-panel.
				surface.canvas.tabIndex = -1;
				const clipboard = gtkClipboardKeys(page);
				surface.canvas.addEventListener('keydown', clipboard.keydown);
				surface.canvas.addEventListener('keypress', clipboard.keypress);
				surface.canvas.addEventListener('keyup', clipboard.keyup);
				surface.canvas.addEventListener('paste', clipboard.paste);
			}
			surface.canvas.style.left = `${surface.x}px`;
			surface.canvas.style.top = `${surface.y}px`;
			surface.canvas.style.visibility = 'visible';
			layer.append(surface.canvas);
			page.restackWindows();
			return;
		}
		this.openFrame(surface);
		page.restackWindows();
	}

	private openFrame(surface: BroadwaySurface): void {
		const id = surface.id;
		const entry = this.registry.get(id);
		const holder = document.createElement('div');
		holder.className = 'vo-gtk-holder';
		holder.tabIndex = -1;
		let framed: FramedSurface | null = null;
		const owned = this.identityOf(id);
		const identity: GtkWmIdentity = owned ?? { appId: this.appId, title: this.title, icon: this.icon };
		// a header-bar window moves, maximizes, minimizes and closes itself
		// with GTK's own buttons and drag (gdk_broadway_window_begin_move_drag
		// moves the surface, and the frame follows it); the vibeOS window still
		// gives it the resize edges, stacking, focus and the taskbar entry
		const clientDecorated = ((entry?.state ?? 0) & stateClientDecorated) !== 0;
		const win = this.host.api.openWindow({
			chrome: clientDecorated,
			title: entry?.title || identity.title,
			appId: identity.appId,
			desktopId: identity.desktopId,
			program: identity.program,
			icon: entry?.icon || identity.icon,
			// GDK leaves unpositioned toplevels at (0, 0) or broadwaydDefault (100, 100);
			// omit x/y unless explicitly positioned so xfwm placement centers them.
			...(surface.positioned && (surface.x > 0 || surface.y > 0) ? { x: this.origin().x + surface.x, y: this.origin().y + surface.y } : {}),
			width: surface.width,
			height: Math.max(0, surface.height - 20),
			minWidth: 120,
			minHeight: 10,
			beforeClose: () => {
				if (framed == null || framed.allowClose || this.detached) return true;
				// like the close button of xfwm4: WM_DELETE_WINDOW, the
				// application decides (Mousepad asks to save first)
				this.action(id, actionClose);
				return false;
			},
			render: (target) => {
				target.content.classList.add('vo-gtk-content');
				target.content.append(holder);
				return () => framed?.cleanup();
			},
		});
		const element = win.element;
		element.dataset.gtkSurface = String(id);
		if (clientDecorated) element.classList.add('vo-gtk-csd');
		element.dataset.gtkApp = identity.appId;
		if (identity.program) element.dataset.gtkProgram = identity.program;
		if (identity.pid) element.dataset.gtkPid = String(identity.pid);
		surface.canvas.style.left = '0';
		surface.canvas.style.top = '0';
		surface.canvas.style.visibility = 'visible';
		holder.append(surface.canvas);

		const listeners: Array<() => void> = [];
		const on = <K extends keyof HTMLElementEventMap>(
			node: HTMLElement,
			type: K,
			listener: (event: HTMLElementEventMap[K]) => void
		) => {
			node.addEventListener(type, listener);
			listeners.push(() => node.removeEventListener(type, listener));
		};
		const current: FramedSurface = {
			surface,
			win,
			holder,
			allowClose: false,
			identity,
			identified: owned != null,
			pending: [],
			syncFrame: 0,
			cleanup: () => {
				for (const remove of listeners) remove();
				resizeObserver.disconnect();
				styleObserver.disconnect();
				cancelAnimationFrame(current.syncFrame);
				if (this.framed.get(id) === current) this.framed.delete(id);
			},
		};
		framed = current;
		this.framed.set(id, current);

		// keyboard: the focused vibeOS window's holder has the DOM focus and
		// its keys go to broadwayd, which sends them to its focused window.
		// vibeOS shortcuts run before, in the capture phase, and cancel the
		// chords they use.
		const clipboard = gtkClipboardKeys(this.page);
		on(holder, 'keydown', clipboard.keydown);
		on(holder, 'keypress', clipboard.keypress);
		on(holder, 'keyup', clipboard.keyup);
		on(holder, 'paste', clipboard.paste);
		listeners.push(clipboard.dispose);

		const resizeObserver = new ResizeObserver(() => this.scheduleSync(current));
		resizeObserver.observe(holder);
		// a press on the frame (titlebar, border) keeps the keyboard on the GTK
		// surface, as xfwm4's frame never takes the focus from the client;
		// without this the browser moves it to the focusable desktop root
		element.addEventListener('mousedown', (event) => {
			const target = event.target instanceof Element ? event.target : null;
			if (target == null || holder.contains(target)) return;
			const control = target.closest('button, input, select, textarea, a, [tabindex]');
			if (control != null && element.contains(control)) return;
			event.preventDefault();
			if (element.classList.contains('vo-active') && document.activeElement !== holder)
				holder.focus({ preventScroll: true });
		});
		let wasActive = element.classList.contains('vo-active');
		let wasHidden = element.hidden;
		let wasMaximized = element.classList.contains('vo-maximized');
		const styleObserver = new MutationObserver(() => {
			this.scheduleSync(current);
			const active = element.classList.contains('vo-active');
			const hidden = element.hidden;
			const maximized = element.classList.contains('vo-maximized');
			if (active && !hidden && (!wasActive || wasHidden)) this.activated(current);
			else if (hidden !== wasHidden) this.syncMinimized(current, hidden);
			if (wasActive && !active) this.scheduleFocusSync();
			// vibeOS restored a window the application had maximized
			if (wasMaximized && !maximized && (this.registry.get(id)?.state ?? 0) & stateMaximized)
				this.action(id, actionUnmaximize);
			wasActive = active;
			wasHidden = hidden;
			wasMaximized = maximized;
		});
		styleObserver.observe(element, { attributes: true, attributeFilter: ['style', 'class', 'hidden'] });

		if (entry) {
			this.applyWindowMetadata(element, entry);
			win.setModal((entry.state & stateModal) !== 0);
			if (entry.state & stateMaximized && !win.isMaximized()) win.toggleMaximize();
		}
		const parentId = surface.transientParent || entry?.transientFor || 0;
		const parent = this.framed.get(parentId);
		if (parent) win.setTransientFor(parent.win);
		// the window manager places the frame around where GTK put the window,
		// or places a window GTK gave no position by xfwm4's rules
		// (xfwmBehavior.ts xfwmPlace ()); syncNow then tells GTK
		const unplaced =
			parentId === 0 && !surface.positioned && (
				(surface.x === 0 && surface.y === 0) ||
				(surface.x === broadwaydDefault && surface.y === broadwaydDefault)
			);
		this.placeFrame(current, unplaced ? this.xfwmPosition(current) : undefined);
		this.syncNow(current);
		if (element.classList.contains('vo-active')) this.activated(current);
		// transients GTK mapped before this window
		for (const other of this.framed.values()) {
			if (other.surface.transientParent === id) other.win.setTransientFor(win);
		}
	}

	// the vibeOS window became the active one: keyboard focus to its holder
	// (not to a titlebar button the window remembered) and broadwayd's focus
	// to its surface
	private activated(entry: FramedSurface): void {
		if (!document.hasFocus()) {
			this.scheduleFocusSync();
			return;
		}
		if (document.activeElement !== entry.holder) entry.holder.focus({ preventScroll: true });
		const minimized = ((this.registry.get(entry.surface.id)?.state ?? 0) & stateMinimized) !== 0;
		if (this.focusedId !== entry.surface.id || minimized) this.action(entry.surface.id, actionActivate);
	}

	// Reconcile after the WM has changed all frame classes, not between
	// the focus-out of one frame and focus-in of the next.
	private scheduleFocusSync(): void {
		if (this.focusSyncQueued || this.detached) return;
		this.focusSyncQueued = true;
		queueMicrotask(() => {
			this.focusSyncQueued = false;
			if (this.detached) return;
			const active = [...this.framed.values()].find(({ win }) =>
				win.element.classList.contains('vo-active') && !win.element.hidden
			);
			if (document.hasFocus() && active) {
				// Preserve the temporary keyboard target while a GTK menu is open.
				if (this.focusedId !== 0 || !this.panelPopupOpen()) this.activated(active);
			} else if (this.focusedId > 0 && this.framed.has(this.focusedId)) {
				this.action(this.focusedId, actionClearFocus);
			}
		});
	}

	// The page minimized or restored the frame (its minimize button, Show
	// Desktop, a transient hidden or shown with its parent). xfwm4 iconifies
	// the client then, so GTK and the native tasklist see it minimized. Only
	// hiding the frame left GTK's window mapped, unminimized and focused: the
	// tasklist's first click on it minimized it in GTK instead of restoring
	// it. A restored frame that is not active (a transient coming back with
	// its parent) is deiconified without taking the focus; an active one is
	// handled by activated ().
	private syncMinimized(entry: FramedSurface, hidden: boolean): void {
		const id = entry.surface.id;
		const minimized = ((this.registry.get(id)?.state ?? 0) & stateMinimized) !== 0;
		if (hidden && !minimized && entry.surface.visible) this.action(id, actionMinimize);
		else if (!hidden && minimized) this.action(id, actionUnminimize);
	}

	// the frame offsets: holder position inside the window, and the frame's
	// extra width and height
	private frameMetrics(entry: FramedSurface): { left: number; top: number; extraWidth: number; extraHeight: number } {
		const outer = entry.win.element.getBoundingClientRect();
		const inner = entry.holder.getBoundingClientRect();
		return {
			left: Math.round(inner.left - outer.left),
			top: Math.round(inner.top - outer.top),
			extraWidth: Math.round(outer.width - inner.width),
			extraHeight: Math.round(outer.height - inner.height),
		};
	}

	// clientInitPosition () for a window without a position: the frame's
	// place in the work area, as the content position GTK gets
	private xfwmPosition(entry: FramedSurface): { x: number; y: number } {
		const metrics = this.frameMetrics(entry);
		const origin = this.origin();
		// the Broadway root includes native panels; placement must instead use
		// the actual WM workarea after struts, in viewport coordinates.
		const area = this.host.workarea();
		const workareaRect = {
			x: area.left,
			y: area.top,
			width: Math.max(1, window.innerWidth - area.left - area.right),
			height: Math.max(1, window.innerHeight - area.top - area.bottom),
		};
		const width = entry.surface.width + metrics.extraWidth;
		const height = entry.surface.height + metrics.extraHeight;
		const others = [...this.host.windowsLayer.querySelectorAll<HTMLElement>(':scope > .vo-window')]
			.filter((node) => node !== entry.win.element && !node.hidden && !node.classList.contains('vo-window-closing') && !node.classList.contains('vo-workspace-hidden') && !node.classList.contains('vo-xfwm-fullscreen'))
			.map((node) => {
				const rect = node.getBoundingClientRect();
				return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
			});
		const placed = frozenPlacementEnabled()
			? xfwmPlaceFrozen(width, height, workareaRect, others)
			: xfwmPlace(width, height, workareaRect, others, metrics);
		return { x: placed.x - origin.x + metrics.left, y: placed.y - origin.y + metrics.top };
	}

	// moves the vibeOS window so its content has GTK's root geometry (or the
	// given position), as far as the workarea allows
	private placeFrame(entry: FramedSurface, at?: { x: number; y: number }): void {
		const { surface, win } = entry;
		if (win.isMaximized() || entry.win.element.hidden) return;
		const metrics = this.frameMetrics(entry);
		const origin = this.origin();
		win.setBounds(
			origin.x + (at?.x ?? surface.x) - metrics.left,
			origin.y + (at?.y ?? surface.y) - metrics.top,
			surface.width + metrics.extraWidth,
			surface.height + metrics.extraHeight
		);
	}

	private contentGeometry(entry: FramedSurface): Geometry | null {
		if (entry.win.element.hidden || !entry.win.element.isConnected) return null;
		const rect = entry.holder.getBoundingClientRect();
		if (rect.width < 1 || rect.height < 1) return null;
		const origin = this.origin();
		return {
			x: Math.round(rect.left - origin.x),
			y: Math.round(rect.top - origin.y),
			width: Math.round(rect.width),
			height: Math.round(rect.height),
		};
	}

	private scheduleSync(entry: FramedSurface): void {
		if (entry.syncFrame) return;
		entry.syncFrame = requestAnimationFrame(() => {
			entry.syncFrame = 0;
			this.syncNow(entry);
		});
	}

	// tells GTK where the vibeOS window put its content: a move is a
	// configure notify (broadway.js's 'w'), a new size a MOVE_RESIZE action,
	// which the owning GDK client performs with gdk_window_move_resize
	private syncNow(entry: FramedSurface): void {
		if (this.detached || entry.allowClose) return;
		const geometry = this.contentGeometry(entry);
		if (geometry == null) return;
		const { surface } = entry;
		if (geometry.x !== surface.x || geometry.y !== surface.y) {
			surface.x = geometry.x;
			surface.y = geometry.y;
			this.page.sendConfigureNotify(surface);
		}
		if (geometry.width === surface.width && geometry.height === surface.height) return;
		const last = entry.pending[entry.pending.length - 1];
		if (last && sameGeometry(last, geometry)) return;
		entry.pending.push(geometry);
		if (entry.pending.length > 16) entry.pending.shift();
		this.action(surface.id, actionMoveResize, geometry.x, geometry.y, geometry.width, geometry.height);
	}

	private moveResizeSurface(
		id: number,
		hasPos: boolean,
		x: number,
		y: number,
		hasSize: boolean,
		width: number,
		height: number
	): void {
		const page = this.page;
		const surface = page.surfaces[id];
		if (surface == null) return;
		if (hasPos) {
			surface.positioned = true;
			surface.x = x;
			surface.y = y;
		}
		if (hasSize) {
			surface.width = width;
			surface.height = height;
			page.resizeCanvas(surface.canvas, width * this.scale, height * this.scale);
			surface.canvas.style.width = `${width}px`;
			surface.canvas.style.height = `${height}px`;
		}
		const entry = this.framed.get(id);
		if (entry) {
			const answered = entry.pending.findIndex(
				(e) => (!hasSize || (e.width === width && e.height === height)) && (!hasPos || (e.x === x && e.y === y))
			);
			if (answered >= 0) entry.pending.splice(0, answered + 1);
			// GTK moved or resized the window itself (gtk_window_move,
			// gtk_window_resize, a size below its minimum): the frame follows
			else {
				this.drain();
				this.placeFrame(entry);
			}
			// GDK finishes a resize at the configure notify; it reports where
			// the content really is
			const geometry = this.contentGeometry(entry);
			if (geometry) {
				surface.x = geometry.x;
				surface.y = geometry.y;
			}
			page.sendConfigureNotify(surface);
			this.scheduleSync(entry);
			return;
		}
		if (surface.visible && hasPos) {
			surface.canvas.style.left = `${surface.x}px`;
			surface.canvas.style.top = `${surface.y}px`;
		}
		if (surface.visible && this.overlays.has(id)) this.publishShell(surface, true);
		page.sendConfigureNotify(surface);
	}

	private hideSurface(id: number): void {
		const page = this.page;
		if (page.grab.window === id) page.doUngrab();
		const surface = page.surfaces[id];
		if (surface == null || !surface.visible) return;
		surface.visible = false;
		this.drain();
		const entry = this.framed.get(id);
		if (entry) {
			// gtk_window_iconify: GDK keeps the window, vibeOS minimizes it
			if (((this.registry.get(id)?.state ?? 0) & stateMinimized) !== 0) {
				entry.win.minimize();
				return;
			}
			this.closeFrame(entry);
		}
		if (this.overlays.has(id)) this.publishShell(surface, false);
		this.overlays.delete(id);
		surface.canvas.style.visibility = 'hidden';
		surface.canvas.remove();
	}

	private closeFrame(entry: FramedSurface): void {
		entry.allowClose = true;
		entry.win.close();
		entry.cleanup();
		entry.surface.canvas.remove();
	}

	private deleteSurface(id: number): void {
		const page = this.page;
		if (page.grab.window === id) page.doUngrab();
		const surface = page.surfaces[id];
		if (surface == null) return;
		const index = page.stackingOrder.indexOf(surface);
		if (index >= 0) page.stackingOrder.splice(index, 1);
		const entry = this.framed.get(id);
		if (entry) this.closeFrame(entry);
		if (this.overlays.has(id)) this.publishShell(surface, false);
		this.overlays.delete(id);
		surface.canvas.remove();
		if (page.windowWithMouse === id) page.windowWithMouse = 0;
		if (page.realWindowWithMouse === id) page.realWindowWithMouse = 0;
		delete page.surfaces[id];
		this.registry.delete(id);
	}

	// ---- input ----

	private ownCanvas(target: EventTarget | null): target is SurfaceCanvas {
		return (
			target instanceof HTMLCanvasElement &&
			(target as SurfaceCanvas).surface != null &&
			this.page.surfaces[(target as SurfaceCanvas).surface!.id] === (target as SurfaceCanvas).surface
		);
	}

	// the visible modal transient blocking input to SURFACE, if any
	private modalChild(id: number): FramedSurface | null {
		for (const entry of this.framed.values()) {
			if (entry.surface.transientParent !== id && this.registry.get(entry.surface.id)?.transientFor !== id)
				continue;
			if (entry.win.element.hidden) continue;
			if (((this.registry.get(entry.surface.id)?.state ?? 0) & stateModal) === 0) continue;
			return this.modalChild(entry.surface.id) ?? entry;
		}
		return null;
	}

	private listenCanvas(canvas: SurfaceCanvas): void {
		const page = this.page;
		canvas.addEventListener('pointerdown', (event) => {
			const id = canvas.surface?.id ?? 0;
			if (this.modalChild(id)) return;
			if (event.pointerType === 'mouse' || event.pointerType === 'pen') canvas.setPointerCapture(event.pointerId);
		});
		canvas.addEventListener('mousedown', (event) => {
			event.preventDefault();
			const id = canvas.surface?.id ?? 0;
			const modal = this.modalChild(id);
			if (modal) {
				// xfwm4 gives the activation to the modal dialog instead
				this.blockedButtons.add(event.button);
				modal.win.focus();
				return;
			}
			// A desktop click is not a window activation in broadwayd. Clear
			// the page's active frame explicitly before giving the desktop
			// keyboard focus, otherwise GTK keeps the terminal focused.
			if (canvas.dataset.gtkShell === 'desktop' && !page.grab.window) {
				for (const active of this.host.windowsLayer.querySelectorAll('.vo-window.vo-active'))
					active.classList.remove('vo-active');
				this.focusShell('desktop', true);
			}
			page.onMouseDown(event);
			const entry = this.framed.get(id);
			if (entry && document.activeElement !== entry.holder) entry.holder.focus({ preventScroll: true });
		});
		canvas.addEventListener('mouseup', (event) => {
			event.preventDefault();
			if (this.blockedButtons.delete(event.button)) return;
			page.onMouseUp(event);
		});
		canvas.addEventListener('mousemove', (event) => {
			page.onMouseMove(event);
		});
		canvas.addEventListener('mouseover', (event) => {
			page.onMouseOver(event);
		});
		canvas.addEventListener('mouseout', (event) => {
			page.onMouseOut(event);
		});
		canvas.addEventListener(
			'wheel',
			(event) => {
				event.preventDefault();
				event.stopPropagation();
				if (event.deltaY === 0) return;
				page.updateForEvent(event);
				const id = canvas.surface?.id ?? 0;
				const positions = page.getPositionsFromEvent(event, id);
				// broadway.js's onMouseWheel: 0 scrolls up, 1 down
				page.sendInput('s', [
					page.realWindowWithMouse,
					id,
					positions.rootX,
					positions.rootY,
					positions.winX,
					positions.winY,
					page.lastState,
					event.deltaY > 0 ? 1 : 0,
				]);
			},
			{ passive: false }
		);
		canvas.addEventListener('contextmenu', (event) => {
			event.preventDefault();
			event.stopPropagation();
		});
	}

	// While GTK holds an explicit pointer grab (an open menu, a combo list),
	// pointer events outside this runtime's surfaces go to the grab window, as
	// an X server sends them, and vibeOS does not act on that press.
	private listenDocument(): void {
		const page = this.page;
		const grabbed = (event: Event): boolean =>
			!this.detached && page.grab.window != null && !page.grab.implicit && !this.ownCanvas(event.target);
		const pointerDown = (event: PointerEvent) => {
			if (grabbed(event)) event.stopPropagation();
		};
		const mouseDown = (event: MouseEvent) => {
			if (!grabbed(event)) return;
			event.stopPropagation();
			event.preventDefault();
			page.onMouseDown(event);
		};
		const mouseUp = (event: MouseEvent) => {
			if (!grabbed(event)) return;
			event.stopPropagation();
			event.preventDefault();
			page.onMouseUp(event);
		};
		const mouseMove = (event: MouseEvent) => {
			if (grabbed(event)) page.onMouseMove(event);
		};
		let resizeFrame = 0;
		const onResize = () => {
			if (resizeFrame) return;
			resizeFrame = requestAnimationFrame(() => {
				resizeFrame = 0;
				this.layoutChanged();
			});
		};
		// a devicePixelRatio change (another display, page zoom) fires no
		// resize event when the CSS viewport keeps its size
		let resolution: MediaQueryList | null = null;
		const watchResolution = () => {
			resolution?.removeEventListener('change', onResolution);
			resolution = window.matchMedia?.(`(resolution: ${window.devicePixelRatio || 1}dppx)`) ?? null;
			resolution?.addEventListener('change', onResolution);
		};
		const onResolution = () => {
			watchResolution();
			this.layoutChanged();
			this.refreshNamedCursors();
		};
		watchResolution();
		const stopCursorSettings = xfconf.subscribe((change) => {
			if (change.path === '/Gtk/CursorThemeName' || change.path === '/Gtk/CursorThemeSize')
				this.refreshNamedCursors();
		}, {channel: 'xsettings'});
		const stopSettings = xfconf.subscribe(() => this.layoutChanged(), {
			channel: 'xsettings',
			path: '/Vibeos/RenderAtScreenResolution',
		});
		document.addEventListener('pointerdown', pointerDown, true);
		document.addEventListener('mousedown', mouseDown, true);
		document.addEventListener('mouseup', mouseUp, true);
		document.addEventListener('mousemove', mouseMove, true);
		window.addEventListener('resize', onResize);
		const onFocusChange = () => this.scheduleFocusSync();
		window.addEventListener('focus', onFocusChange);
		window.addEventListener('blur', onFocusChange);
		this.restores.push(() => {
			document.removeEventListener('pointerdown', pointerDown, true);
			document.removeEventListener('mousedown', mouseDown, true);
			document.removeEventListener('mouseup', mouseUp, true);
			document.removeEventListener('mousemove', mouseMove, true);
			window.removeEventListener('resize', onResize);
			window.removeEventListener('focus', onFocusChange);
			window.removeEventListener('blur', onFocusChange);
			resolution?.removeEventListener('change', onResolution);
			stopSettings();
			stopCursorSettings();
		});
	}

	// ---- lifetime ----

	// the windows that carry vibeOS application id APPID
	windowsOf(appId: string): DesktopWindow[] {
		return [...this.framed.values()].filter((entry) => entry.identity.appId === appId).map((entry) => entry.win);
	}

	matches(page: Window): boolean {
		return page === this.page;
	}

	isDetached(): boolean {
		return this.detached;
	}

	// the runtime ended or its page went away: its windows close with it
	detach(): void {
		if (this.detached) return;
		this.detached = true;
		window.clearInterval(this.timer);
		for (const entry of [...this.framed.values()]) this.closeFrame(entry);
		for (const restore of this.restores.splice(0).reverse()) {
			try {
				restore();
			} catch {
				/* the frame's page may be gone */
			}
		}
		try {
			this.displayManager?.close();
			this.daemon?._broadway_wasm_daemon_client_close(this.stream);
		} catch {
			/* the module may be gone */
		}
		for (const id of this.overlays) {
			const surface = this.page.surfaces[id];
			if (surface) this.publishShell(surface, false);
		}
		this.overlay.remove();
		this.underlay.remove();
	}

	session(): GtkWmSession {
		const page = this.page;
		return {
			appId: this.appId,
			windows: [...this.framed.values()].map((entry) => {
				const registry = this.registry.get(entry.surface.id);
				return {
					id: entry.surface.id,
					windowId: entry.win.element.dataset.windowId ?? '',
					appId: entry.identity.appId,
					program: entry.identity.program ?? '',
					pid: entry.identity.pid ?? 0,
					title: registry?.title ?? '',
					x: entry.surface.x,
					y: entry.surface.y,
					width: entry.surface.width,
					height: entry.surface.height,
					modal: ((registry?.state ?? 0) & stateModal) !== 0,
					transientFor: entry.surface.transientParent || registry?.transientFor || 0,
					minimized: entry.win.element.hidden,
				};
			}),
			overlays: [...this.overlays].flatMap((id) => {
				const surface = page.surfaces[id];
				const shell = surface ? this.shellSurface(surface, true) : null;
				return surface
					? [
							{
								id,
								x: surface.x,
								y: surface.y,
								width: surface.width,
								height: surface.height,
								visible: surface.visible,
								...(shell ? { shell: shell.kind, program: shell.program } : {}),
							},
						]
					: [];
			}),
			root: { ...this.rootSize },
		};
	}
}

// Installs window.vibeosGtkWm. layoutChanged () follows the workarea (panel
// struts) into the Broadway root of every attached runtime.
export function installGtkWm(host: GtkWmHost): { layoutChanged(): void } {
	const runtimes: GtkWmRuntime[] = [];
	const live = (): GtkWmRuntime[] => {
		for (let i = runtimes.length - 1; i >= 0; i--) if (runtimes[i].isDetached()) runtimes.splice(i, 1);
		return runtimes;
	};
	// One WM-wide grab, including embedded iframe clients. The overlay stays
	// mounted through the click, so neither the press nor release reaches
	// the underlying client. Return handles, never guessed process IDs.
	let picking = false;
	const pickWindow = (signal?: AbortSignal): Promise<GtkWmPick> => {
		if (signal?.aborted) return Promise.resolve(null);
		if (picking) return Promise.reject(new Error('Window pick already active'));
		const unlock = tryGrabKeyboard('picker');
		if (!unlock) return Promise.reject(new Error('Keyboard grab already active'));
		picking = true;
		return new Promise(resolve => {
			const previous = document.activeElement;
			const shield = document.createElement('div');
			shield.className = 'vo-window-picker';
			shield.tabIndex = -1;
			shield.setAttribute('aria-label', 'Pick a window; Escape cancels');
			Object.assign(shield.style, {
				position: 'fixed', inset: '0', zIndex: '2147483647',
				cursor: 'crosshair', pointerEvents: 'auto', outline: 'none',
				touchAction: 'none', userSelect: 'none',
			});
			let finished = false;
			const swallow = (event: Event): void => {
				event.preventDefault();
				event.stopImmediatePropagation();
			};
			const consume = ['pointerdown', 'pointerup', 'pointermove', 'mousedown', 'mouseup', 'mousemove', 'dblclick', 'contextmenu', 'wheel'] as const;
			const finish = (result: GtkWmPick): void => {
				if (finished) return;
				finished = true;
				const restore = document.activeElement === shield;
				for (const type of consume) window.removeEventListener(type, swallow, true);
				window.removeEventListener('click', click, true);
				window.removeEventListener('auxclick', cancelClick, true);
				window.removeEventListener('keydown', keydown, true);
				window.removeEventListener('keyup', swallow, true);
				window.removeEventListener('blur', cancel);
				window.removeEventListener('pagehide', cancel);
				signal?.removeEventListener('abort', cancel);
				shield.remove();
				picking = false;
				unlock();
				if (restore && previous instanceof HTMLElement && previous.isConnected)
					previous.focus({ preventScroll: true });
				resolve(result);
			};
			const cancel = (): void => finish(null);
			const keydown = (event: KeyboardEvent): void => {
				swallow(event);
				if (event.key === 'Escape' && event.isTrusted) cancel();
			};
			const cancelClick = (event: MouseEvent): void => {
				swallow(event);
				if (event.isTrusted) cancel();
			};
			const click = (event: MouseEvent): void => {
				swallow(event);
				if (!event.isTrusted || event.button !== 0) return;
				// The first element beneath the shield is the actual hit.
				// Do not scan through a panel, popup or desktop to a covered window.
				const hit = document.elementsFromPoint(event.clientX, event.clientY)
					.find(node => node !== shield && !shield.contains(node));
				const frame = hit?.closest<HTMLElement>('.vo-window[data-window-id]');
				const windowId = frame?.dataset.windowId;
				if (!frame || !windowId || !host.windowsLayer.contains(frame) ||
					frame.hidden || frame.classList.contains('vo-workspace-hidden')) {
					finish(null);
					return;
				}
				if (frame.dataset.gtkSurface != null) {
					const surfaceId = Number(frame.dataset.gtkSurface);
					const entry = live().flatMap(runtime => runtime.session().windows)
						.find(entry => entry.id === surfaceId && entry.windowId === windowId && !entry.minimized);
					finish(entry ? { kind: 'gtk', surfaceId, windowId } : null);
				} else finish({ kind: 'html', windowId });
			};
			for (const type of consume) window.addEventListener(type, swallow, { capture: true, passive: false });
			window.addEventListener('click', click, true);
			window.addEventListener('auxclick', cancelClick, true);
			window.addEventListener('keydown', keydown, true);
			window.addEventListener('keyup', swallow, true);
			window.addEventListener('blur', cancel);
			window.addEventListener('pagehide', cancel);
			signal?.addEventListener('abort', cancel, { once: true });
			// Body-level menus and iframe clients must be below this shield.
			(document.fullscreenElement ?? document.body).append(shield);
			shield.focus({ preventScroll: true });
			if (signal?.aborted) cancel();
		});
	};
	window.vibeosGtkWm = {
		version: 1,
		attach(page, options) {
			if (live().some((runtime) => runtime.matches(page)))
				throw new Error('vibeosGtkWm.attach: this page is already attached');
			const element = page.frameElement instanceof HTMLElement ? page.frameElement : null;
			const frame = element?.dataset;
			runtimes.push(
				new GtkWmRuntime(page as BroadwayPage, host, {
					appId: options?.appId ?? frame?.gtkWmApp,
					title: options?.title ?? frame?.gtkWmTitle,
					icon: options?.icon ?? frame?.gtkWmIcon,
					identify: options?.identify ?? (element ? frameIdentities.get(element) : undefined),
				})
			);
		},
		detach(page) {
			for (const runtime of live()) if (runtime.matches(page)) runtime.detach();
		},
		activate: (appId) => {
			const top = live()
				.flatMap((runtime) => runtime.windowsOf(appId))
				.sort((a, b) => Number(a.element.style.zIndex) - Number(b.element.style.zIndex))
				.pop();
			top?.focus();
			return top != null;
		},
		sessions: () => live().map((runtime) => runtime.session()),
		pickWindow,
	};
	return {
		layoutChanged: () => {
			for (const runtime of live()) runtime.layoutChanged();
		},
	};
}
