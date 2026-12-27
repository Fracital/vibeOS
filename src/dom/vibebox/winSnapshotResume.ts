import { assetUrl } from '../types';

export interface SnapshotViewport {
	width: number;
	height: number;
	dpi: number;
}

export interface SnapshotWallpaperPreview {
	id: string;
	name: string;
	eraFrame: string;
	previewPalette: string[];
}

export interface WindowsOsSnapshotEdition {
	id: string;
	name: string;
	family: string;
	version: string;
	build: number;
	themeName: string;
	fontSmoothingMode: string;
	taskbarHeight: number;
	titlebarHeight: number;
	viewport: SnapshotViewport;
	wallpaperPreview: SnapshotWallpaperPreview;
}

export interface WindowsOsSnapshotShellHandles {
	trayHwnd: string;
	startBtnHwnd: string;
	taskBandHwnd: string;
	trayNotifyHwnd: string;
	trayClockHwnd: string;
	progmanHwnd: string;
	defViewHwnd: string;
	listViewHwnd: string;
}

export interface WindowsOsSnapshotWindow {
	hwnd: string;
	order: number;
	className: string;
	title: string;
	parentHwnd: string;
	pid: number;
	tid: number;
	x: number;
	y: number;
	w: number;
	h: number;
	style: string;
	exStyle: string;
}

export interface WindowsOsSnapshotHotResumeApp {
	appId: string;
	sourcePe: string;
	defaultHwnd: string;
	className: string;
	title: string;
}

export interface WindowsOsSnapshotJson {
	schemaVersion: string;
	edition: WindowsOsSnapshotEdition;
	shellHandles: WindowsOsSnapshotShellHandles;
	nextHwnd: string;
	windows: WindowsOsSnapshotWindow[];
	hotResumeApps: WindowsOsSnapshotHotResumeApp[];
}

export interface SnapshotRect {
	x: number;
	y: number;
	w: number;
	h: number;
}

export interface HotResumeAppAllocation {
	appId: string;
	sourcePe: string;
	hwnd: string;
	pid: number;
	tid: number;
	className: string;
	title: string;
	resumedFromSnapshot: boolean;
}

export interface HotResumeTableSummary {
	edition: string;
	shellHandleCount: number;
	windowCount: number;
	nextHwnd: string;
	resumedApps: HotResumeAppAllocation[];
}

const VALID_EDITION_SLUGS = new Set([
	'win31',
	'win95',
	'win98',
	'winme',
	'winnt4',
	'win2k',
	'winxp',
	'win7',
	'win81',
	'win10',
	'win11',
]);

export function editionSlugForVm(vmIdOrFamily: string): string | null {
	const raw = (vmIdOrFamily || '').trim().toLowerCase();
	if (!raw) return null;
	if (VALID_EDITION_SLUGS.has(raw)) return raw;

	if (raw.includes('tiny11') || raw.includes('win11') || raw.includes('windows 11')) return 'win11';
	if (raw.includes('tiny10') || raw.includes('win10') || raw.includes('windows 10')) return 'win10';
	if (raw.includes('tiny81') || raw.includes('win81') || raw.includes('windows 8.1') || raw.includes('win8')) {
		return 'win81';
	}
	if (raw.includes('tiny7') || raw.includes('win7') || raw.includes('windows 7') || raw.includes('vista')) {
		return 'win7';
	}
	if (raw.includes('winxp') || raw.includes('windows xp') || raw.includes('sandboxp')) return 'winxp';
	if (raw.includes('win2k') || raw.includes('windows 2000')) return 'win2k';
	if (raw.includes('winnt4') || raw.includes('winnt3') || raw.includes('winnt') || raw.includes('windows nt')) {
		return 'winnt4';
	}
	if (raw.includes('winme') || raw.includes('windows me') || raw.includes('millennium')) return 'winme';
	if (raw.includes('win98') || raw.includes('windows 98')) return 'win98';
	if (raw.includes('win95') || raw.includes('windows 95')) return 'win95';
	if (
		raw.includes('win31') ||
		raw.includes('win30') ||
		raw.includes('win203') ||
		raw.includes('win101') ||
		raw.includes('windows 3') ||
		raw.includes('windows 2.') ||
		raw.includes('windows 1.')
	) {
		return 'win31';
	}
	return null;
}

const snapshotJsonCache = new Map<string, Promise<WindowsOsSnapshotJson | null>>();

export function clearSnapshotJsonCache(): void {
	snapshotJsonCache.clear();
}

export function loadEditionSnapshotJson(editionSlug: string): Promise<WindowsOsSnapshotJson | null> {
	const slug = editionSlugForVm(editionSlug);
	if (!slug) return Promise.resolve(null);
	const cached = snapshotJsonCache.get(slug);
	if (cached) return cached;

	const pending = (async (): Promise<WindowsOsSnapshotJson | null> => {
		if (typeof fetch !== 'function') return null;
		try {
			const url = assetUrl(`/replays/${slug}.snapshot.json`);
			const res = await fetch(url);
			if (!res.ok) return null;
			const parsed = (await res.json()) as Partial<WindowsOsSnapshotJson>;
			if (
				!parsed ||
				typeof parsed.schemaVersion !== 'string' ||
				!parsed.edition ||
				!parsed.shellHandles ||
				typeof parsed.nextHwnd !== 'string' ||
				!Array.isArray(parsed.windows)
			) {
				return null;
			}
			return parsed as WindowsOsSnapshotJson;
		} catch {
			return null;
		}
	})();

	snapshotJsonCache.set(slug, pending);
	return pending;
}

function parseHwnd(hwnd: string): number {
	const parsed = Number.parseInt(hwnd, 16);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : 0x00010002;
}

function formatHwnd(val: number): string {
	return '0x' + (val >>> 0).toString(16).padStart(8, '0');
}

function normalizeHwndKey(hwnd: string): string {
	return formatHwnd(parseHwnd(hwnd));
}

function normalizeAppId(rawAppId: string): string {
	let id = (rawAppId || '').trim().toLowerCase();
	if (!id) return 'app';
	const slashIdx = Math.max(id.lastIndexOf('/'), id.lastIndexOf('\\'));
	if (slashIdx >= 0) id = id.slice(slashIdx + 1);
	id = id.replace(/\.exe$/i, '').replace(/\.com$/i, '');
	if (id.startsWith('app_')) id = id.slice(4);
	if (id.startsWith('vapp-')) id = id.slice(5);

	switch (id) {
		case 'calc':
			return 'calculator';
		case 'mspaint':
		case 'pbrush':
			return 'paint';
		case 'iexplore':
		case 'msedge':
		case 'edge':
			return 'browser';
		case 'notepad++':
			return 'notepadpp';
		case 'dev-cpp':
			return 'devcpp';
		case 'ida':
			return 'idafree';
		case 'command':
			return 'cmd';
		case 'robloxstudiobeta':
		case 'robloxstudiolauncherbeta':
		case 'robloxstudiolauncher':
		case 'roblox-studio-beta':
			return 'roblox-studio';
		case 'robloxplayerbeta':
		case 'robloxplayerlauncher':
		case 'roblox-player-beta':
			return 'roblox-player';
		case 'control':
		case 'systemsettings':
			return 'settings';
		case 'write':
			return 'wordpad';
		default:
			return id;
	}
}

export class HotResumeHandleTable {
	readonly snapshot: WindowsOsSnapshotJson;
	readonly edition: string;
	private readonly shellHandles: WindowsOsSnapshotShellHandles;
	private readonly windowsByHwnd = new Map<string, WindowsOsSnapshotWindow>();
	private readonly windowsList: WindowsOsSnapshotWindow[] = [];
	private readonly hotAppsById = new Map<string, WindowsOsSnapshotHotResumeApp>();
	private readonly resumedAppsById = new Map<string, HotResumeAppAllocation>();
	private nextHwndVal: number;
	private nextPidVal = 900;

	constructor(snapshot: WindowsOsSnapshotJson) {
		this.snapshot = snapshot;
		this.edition = snapshot.edition.id;
		this.shellHandles = { ...snapshot.shellHandles };

		let maxHwndVal = 0x00010000;
		for (const win of snapshot.windows) {
			const normHwnd = normalizeHwndKey(win.hwnd);
			const copy: WindowsOsSnapshotWindow = { ...win, hwnd: normHwnd };
			this.windowsByHwnd.set(normHwnd, copy);
			this.windowsList.push(copy);
			const num = parseHwnd(normHwnd);
			if (num > maxHwndVal) maxHwndVal = num;
			if (typeof win.pid === 'number' && win.pid >= this.nextPidVal) {
				this.nextPidVal = win.pid + 10;
			}
		}

		const declaredNext = parseHwnd(snapshot.nextHwnd);
		const minSafeNext = (maxHwndVal % 2 === 0 ? maxHwndVal + 2 : maxHwndVal + 1);
		this.nextHwndVal = Math.max(declaredNext, minSafeNext);
		if (this.nextHwndVal % 2 !== 0) {
			this.nextHwndVal += 1;
		}

		for (const app of snapshot.hotResumeApps ?? []) {
			const normId = normalizeAppId(app.appId);
			this.hotAppsById.set(normId, { ...app, defaultHwnd: normalizeHwndKey(app.defaultHwnd) });
		}
	}

	getShellHandle(key: keyof WindowsOsSnapshotShellHandles): string | null {
		const value = this.shellHandles[key];
		return typeof value === 'string' && value.length > 0 ? value : null;
	}

	getShellHandles(): WindowsOsSnapshotShellHandles {
		return { ...this.shellHandles };
	}

	getWindowByHwnd(hwnd: string): WindowsOsSnapshotWindow | undefined {
		if (!hwnd) return undefined;
		return this.windowsByHwnd.get(normalizeHwndKey(hwnd));
	}

	getWindows(): readonly WindowsOsSnapshotWindow[] {
		return this.windowsList;
	}

	getNextHwnd(): string {
		return formatHwnd(this.nextHwndVal);
	}

	allocateNextHwnd(
		className: string,
		title: string,
		parentHwnd = '0x00000000',
		rect: SnapshotRect = { x: 120, y: 72, w: 680, h: 460 },
		pid?: number,
		tid?: number
	): WindowsOsSnapshotWindow {
		while (this.windowsByHwnd.has(formatHwnd(this.nextHwndVal))) {
			this.nextHwndVal += 2;
		}
		const assignedNum = this.nextHwndVal;
		this.nextHwndVal += 2;
		const assignedHwnd = formatHwnd(assignedNum);

		const assignedPid = typeof pid === 'number' && pid > 0 ? pid : this.allocatePid();
		const assignedTid = typeof tid === 'number' && tid > 0 ? tid : assignedPid + 4;

		const record: WindowsOsSnapshotWindow = {
			hwnd: assignedHwnd,
			order: this.windowsList.length + 1,
			className,
			title,
			parentHwnd: parentHwnd || '0x00000000',
			pid: assignedPid,
			tid: assignedTid,
			x: Math.round(rect.x),
			y: Math.round(rect.y),
			w: Math.max(1, Math.round(rect.w)),
			h: Math.max(1, Math.round(rect.h)),
			style: 'WS_OVERLAPPEDWINDOW|WS_VISIBLE',
			exStyle: 'WS_EX_APPWINDOW',
		};
		this.windowsByHwnd.set(assignedHwnd, record);
		this.windowsList.push(record);
		return record;
	}

	resumeAppHandle(appId: string): HotResumeAppAllocation {
		const normId = normalizeAppId(appId);
		const existing = this.resumedAppsById.get(normId);
		if (existing) return existing;

		const spec = this.hotAppsById.get(normId);
		const pid = this.allocatePid();
		const tid = pid + 4;

		if (spec) {
			const defaultHwnd = normalizeHwndKey(spec.defaultHwnd);
			const defaultNum = parseHwnd(defaultHwnd);
			let hwnd: string;
			if (!this.windowsByHwnd.has(defaultHwnd)) {
				hwnd = defaultHwnd;
				const rec: WindowsOsSnapshotWindow = {
					hwnd,
					order: this.windowsList.length + 1,
					className: spec.className,
					title: spec.title,
					parentHwnd: '0x00000000',
					pid,
					tid,
					x: 110,
					y: 68,
					w: 720,
					h: 480,
					style: 'WS_OVERLAPPEDWINDOW|WS_VISIBLE',
					exStyle: 'WS_EX_APPWINDOW',
				};
				this.windowsByHwnd.set(hwnd, rec);
				this.windowsList.push(rec);
				if (defaultNum >= this.nextHwndVal) {
					this.nextHwndVal = defaultNum + 2;
				}
			} else {
				const allocated = this.allocateNextHwnd(spec.className, spec.title, '0x00000000', undefined, pid, tid);
				hwnd = allocated.hwnd;
			}
			const alloc: HotResumeAppAllocation = {
				appId: normId,
				sourcePe: spec.sourcePe,
				hwnd,
				pid,
				tid,
				className: spec.className,
				title: spec.title,
				resumedFromSnapshot: true,
			};
			this.resumedAppsById.set(normId, alloc);
			return alloc;
		}

		const fallbackPe = `${normId}.exe`;
		const allocated = this.allocateNextHwnd('VibeAppWindow', appId || normId, '0x00000000', undefined, pid, tid);
		const alloc: HotResumeAppAllocation = {
			appId: normId,
			sourcePe: fallbackPe,
			hwnd: allocated.hwnd,
			pid: allocated.pid,
			tid: allocated.tid,
			className: allocated.className,
			title: allocated.title,
			resumedFromSnapshot: false,
		};
		this.resumedAppsById.set(normId, alloc);
		return alloc;
	}

	toSummary(): HotResumeTableSummary {
		return {
			edition: this.edition,
			shellHandleCount: Object.keys(this.shellHandles).length,
			windowCount: this.windowsList.length,
			nextHwnd: this.getNextHwnd(),
			resumedApps: Array.from(this.resumedAppsById.values()),
		};
	}

	private allocatePid(): number {
		const pid = this.nextPidVal;
		this.nextPidVal += 10;
		return pid;
	}
}

const SHELL_CHROME_CLASSES = new Set([
	'LogonUIHost',
	'Dwm',
	'Shell_TrayWnd',
	'Button',
	'MSTaskSwWClass',
	'TrayNotifyWnd',
	'TrayClockWClass',
	'Progman',
	'SHELLDLL_DefView',
	'SysListView32',
]);

function isVisibleWindow(win: WindowsOsSnapshotWindow): boolean {
	return typeof win.style === 'string' && win.style.includes('WS_VISIBLE');
}

function getEditionTaskbarPalette(editionId: string): {
	barBg: string;
	barBorder: string;
	startBg: string;
	startFg: string;
	clockFg: string;
	titleBarBg: string;
	titleBarFg: string;
	winBg: string;
} {
	switch (editionId) {
		case 'winxp':
			return {
				barBg: '#245edb',
				barBorder: '#3d80f0',
				startBg: '#3c9a3d',
				startFg: '#ffffff',
				clockFg: '#ffffff',
				titleBarBg: '#0054e3',
				titleBarFg: '#ffffff',
				winBg: '#ece9d8',
			};
		case 'win7':
			return {
				barBg: 'rgba(22, 48, 78, 0.86)',
				barBorder: 'rgba(180, 220, 255, 0.55)',
				startBg: '#2b7de9',
				startFg: '#ffffff',
				clockFg: '#ffffff',
				titleBarBg: 'rgba(69, 128, 196, 0.92)',
				titleBarFg: '#ffffff',
				winBg: '#f0f0f0',
			};
		case 'win81':
			return {
				barBg: '#1c1c28',
				barBorder: '#3a3a4c',
				startBg: '#1d70b8',
				startFg: '#ffffff',
				clockFg: '#f2f2f2',
				titleBarBg: '#1d70b8',
				titleBarFg: '#ffffff',
				winBg: '#ffffff',
			};
		case 'win10':
			return {
				barBg: 'rgba(18, 24, 34, 0.92)',
				barBorder: 'rgba(255, 255, 255, 0.14)',
				startBg: '#0078d7',
				startFg: '#ffffff',
				clockFg: '#f3f3f3',
				titleBarBg: '#0078d7',
				titleBarFg: '#ffffff',
				winBg: '#ffffff',
			};
		case 'win11':
			return {
				barBg: 'rgba(243, 246, 252, 0.9)',
				barBorder: 'rgba(15, 23, 42, 0.16)',
				startBg: '#0067c0',
				startFg: '#ffffff',
				clockFg: '#1f2937',
				titleBarBg: '#f3f6fc',
				titleBarFg: '#111827',
				winBg: '#ffffff',
			};
		default:
			return {
				barBg: '#c0c0c0',
				barBorder: '#ffffff',
				startBg: '#c0c0c0',
				startFg: '#000000',
				clockFg: '#000000',
				titleBarBg: '#000080',
				titleBarFg: '#ffffff',
				winBg: '#d4d0c8',
			};
	}
}

export function renderSnapshotPreviewFromJson(
	canvas: HTMLCanvasElement,
	snapshot: WindowsOsSnapshotJson,
	wallpaperImg?: HTMLImageElement | null
): void {
	const ctx = canvas.getContext('2d');
	if (!ctx) return;

	const cw = Math.max(1, canvas.width || 320);
	const ch = Math.max(1, canvas.height || 180);
	const vpW = Math.max(1, snapshot.edition.viewport?.width || 1280);
	const vpH = Math.max(1, snapshot.edition.viewport?.height || 720);
	const scaleX = cw / vpW;
	const scaleY = ch / vpH;
	const palette = snapshot.edition.wallpaperPreview?.previewPalette ?? ['#004275', '#0078d7'];
	const chrome = getEditionTaskbarPalette(snapshot.edition.id);

	ctx.save();
	ctx.clearRect(0, 0, cw, ch);

	// 1. Wallpaper image or previewPalette gradient fallback
	const hasWallpaper =
		Boolean(wallpaperImg) &&
		typeof wallpaperImg?.naturalWidth === 'number' &&
		wallpaperImg.naturalWidth > 0 &&
		typeof wallpaperImg?.naturalHeight === 'number' &&
		wallpaperImg.naturalHeight > 0;

	if (hasWallpaper && wallpaperImg) {
		ctx.drawImage(wallpaperImg, 0, 0, cw, ch);
	} else {
		const grad = ctx.createLinearGradient(0, 0, cw, ch);
		if (palette.length >= 2) {
			for (let i = 0; i < palette.length; i++) {
				grad.addColorStop(i / (palette.length - 1), palette[i]);
			}
		} else {
			grad.addColorStop(0, palette[0] || '#004275');
			grad.addColorStop(1, palette[0] || '#0078d7');
		}
		ctx.fillStyle = grad;
		ctx.fillRect(0, 0, cw, ch);
	}

	// 2. Desktop icon grid accents on the left edge (scaled from viewport)
	const taskbarH = Math.max(10, Math.round((snapshot.edition.taskbarHeight || 30) * scaleY));
	const workAreaH = Math.max(1, ch - taskbarH);
	const iconSize = Math.max(8, Math.round(32 * Math.min(scaleX, scaleY)));
	const iconGapY = Math.max(12, Math.round(68 * scaleY));
	const iconX = Math.max(6, Math.round(22 * scaleX));
	const desktopLabels = ['PC', 'Bin', 'Web'];
	for (let i = 0; i < desktopLabels.length; i++) {
		const iy = Math.max(6, Math.round(18 * scaleY)) + i * iconGapY;
		if (iy + iconSize > workAreaH - 6) break;
		ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
		ctx.fillRect(iconX, iy, iconSize, iconSize);
		ctx.strokeStyle = 'rgba(0, 0, 0, 0.35)';
		ctx.lineWidth = 1;
		ctx.strokeRect(iconX + 0.5, iy + 0.5, iconSize - 1, iconSize - 1);
	}

	// 3. Draw every visible non-LogonUI, non-shell-chrome window scaled from viewport
	const visibleAppWindows = (snapshot.windows || []).filter(
		(w) => isVisibleWindow(w) && !SHELL_CHROME_CLASSES.has(w.className) && w.w > 0 && w.h > 0
	);
	const titlebarH = Math.max(6, Math.round((snapshot.edition.titlebarHeight || 24) * scaleY));

	for (const win of visibleAppWindows) {
		const wx = Math.round(win.x * scaleX);
		const wy = Math.round(win.y * scaleY);
		const ww = Math.max(20, Math.round(win.w * scaleX));
		const wh = Math.max(16, Math.round(win.h * scaleY));

		ctx.fillStyle = chrome.winBg;
		ctx.fillRect(wx, wy, ww, wh);
		ctx.fillStyle = chrome.titleBarBg;
		ctx.fillRect(wx, wy, ww, Math.min(titlebarH, wh));
		ctx.strokeStyle = 'rgba(0, 0, 0, 0.45)';
		ctx.lineWidth = 1;
		ctx.strokeRect(wx + 0.5, wy + 0.5, ww - 1, wh - 1);

		if (win.title && ww > 32 && titlebarH >= 6) {
			ctx.fillStyle = chrome.titleBarFg;
			ctx.font = `${Math.max(6, Math.min(11, titlebarH - 1))}px sans-serif`;
			ctx.textBaseline = 'middle';
			ctx.fillText(win.title.slice(0, 28), wx + 4, wy + Math.floor(titlebarH / 2));
		}
	}

	// 4. Authentic taskbar at snapshot.edition.taskbarHeight
	const barY = ch - taskbarH;
	ctx.fillStyle = chrome.barBg;
	ctx.fillRect(0, barY, cw, taskbarH);
	ctx.fillStyle = chrome.barBorder;
	ctx.fillRect(0, barY, cw, 1);

	// 5. Start button from snapshot.shellHandles.startBtnHwnd
	const startWin = snapshot.windows.find((w) => w.hwnd === snapshot.shellHandles.startBtnHwnd);
	const startW = startWin ? Math.max(16, Math.round(startWin.w * scaleX)) : Math.max(18, Math.round(54 * scaleX));
	const startX = startWin
		? Math.max(2, Math.round(startWin.x * scaleX))
		: snapshot.edition.id === 'win11'
			? Math.floor((cw - startW) / 2)
			: 2;
	const startPadY = Math.max(1, Math.floor(taskbarH * 0.14));
	const startH = Math.max(6, taskbarH - startPadY * 2);

	ctx.fillStyle = chrome.startBg;
	ctx.fillRect(startX, barY + startPadY, startW, startH);
	if (snapshot.edition.id !== 'win11' && snapshot.edition.id !== 'win7' && startW >= 14) {
		ctx.fillStyle = chrome.startFg;
		ctx.font = `bold ${Math.max(6, Math.min(10, startH - 1))}px sans-serif`;
		ctx.textBaseline = 'middle';
		const label = (startWin?.title || 'Start').slice(0, 8);
		ctx.fillText(label, startX + 3, barY + Math.floor(taskbarH / 2));
	}

	// 6. Tray clock from snapshot.shellHandles.trayClockHwnd
	const clockWin = snapshot.windows.find((w) => w.hwnd === snapshot.shellHandles.trayClockHwnd);
	const clockText = clockWin?.title || '12:00 PM';
	const clockW = clockWin ? Math.max(28, Math.round(clockWin.w * scaleX)) : Math.max(32, Math.round(72 * scaleX));
	const clockX = Math.max(startX + startW + 4, cw - clockW - 4);
	ctx.fillStyle = chrome.clockFg;
	ctx.font = `${Math.max(7, Math.min(10, taskbarH - 4))}px sans-serif`;
	ctx.textBaseline = 'middle';
	ctx.fillText(clockText, clockX, barY + Math.floor(taskbarH / 2));

	ctx.restore();
}
