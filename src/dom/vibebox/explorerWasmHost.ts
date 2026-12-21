// DOM host for mounting the freestanding vibe-explorer.wasm shell view inside
// winxp and winxp-x64.
//
// Flag: localStorage['vibebox.explorerWasm'] (default ON; set to '0' to opt out).

import {
	EXPLORER_ERA,
	EXPLORER_VIEW_MODE,
	ExplorerWasmInstance,
	loadExplorerWasm,
	warmExplorerWasm,
	type ExplorerWasmExports,
} from '../../nt/explorer/wasmExplorerLoader';
import {
	ExplorerFsBridge,
	type ExplorerDirEntry,
	type ExplorerFsSource,
	type ExplorerItemProperties,
} from '../../nt/explorer/explorerFsBridge';

export const EXPLORER_WASM_FLAG = 'vibebox.explorerWasm';

export function isExplorerWasmEnabled(): boolean {
	try {
		return typeof localStorage === 'undefined' || localStorage.getItem(EXPLORER_WASM_FLAG) !== '0';
	} catch {
		return true;
	}
}

export function preloadExplorerWasm(
	wasmUrl?: string,
	resolveUrl?: (path: string) => string,
): Promise<ExplorerWasmExports | null> {
	if (!isExplorerWasmEnabled()) return Promise.resolve(null);
	return warmExplorerWasm(wasmUrl, resolveUrl);
}

export interface ExplorerWasmHostMetrics {
	loadMs: number;
	firstRenderMs: number;
	lastNavigationMs: number;
	width: number;
	height: number;
}

export interface ExplorerWasmHostOptions {
	presetKey?: string;
	initialRoot?: string;
	initialViewMode?: number;
	wasmUrl?: string;
	exports?: ExplorerWasmExports;
	source?: ExplorerFsSource;
	onActivateFile?: (fullWinPath: string, name: string, size: number) => void;
	onStatus?: (text: string) => void;
	onShowProperties?: (props: ExplorerItemProperties) => void;
	onRequestRename?: (idx: number, currentName: string) => Promise<string | null> | string | null;
}

export interface MountedExplorerWasmShell {
	readonly root: HTMLDivElement;
	readonly addressInput: HTMLInputElement;
	readonly canvas: HTMLCanvasElement;
	readonly bridge: ExplorerFsBridge;
	readonly explorer: ExplorerWasmInstance;
	readonly metrics: ExplorerWasmHostMetrics;
	navigateTo(winPath: string): Promise<void>;
	setViewMode(mode: number): void;
	refresh(): Promise<void>;
	dispose(): void;
}

const DEFAULT_FALLBACK_TREE: Record<string, ExplorerDirEntry[]> = {
	'C:\\': [
		{ name: 'WINDOWS', isDirectory: true, size: 0 },
		{ name: 'Program Files', isDirectory: true, size: 0 },
		{ name: 'Documents and Settings', isDirectory: true, size: 0 },
		{ name: 'AUTOEXEC.BAT', isDirectory: false, size: 24 },
		{ name: 'CONFIG.SYS', isDirectory: false, size: 128 },
		{ name: 'boot.ini', isDirectory: false, size: 211 },
	],
	'C:\\WINDOWS': [
		{ name: 'system32', isDirectory: true, size: 0 },
		{ name: 'Temp', isDirectory: true, size: 0 },
		{ name: 'explorer.exe', isDirectory: false, size: 1033728 },
		{ name: 'notepad.exe', isDirectory: false, size: 69120 },
		{ name: 'regedit.exe', isDirectory: false, size: 146432 },
		{ name: 'win.ini', isDirectory: false, size: 219 },
	],
	'C:\\WINDOWS\\system32': [
		{ name: 'drivers', isDirectory: true, size: 0 },
		{ name: 'cmd.exe', isDirectory: false, size: 389120 },
		{ name: 'kernel32.dll', isDirectory: false, size: 989696 },
		{ name: 'ntdll.dll', isDirectory: false, size: 714752 },
		{ name: 'shell32.dll', isDirectory: false, size: 8461312 },
		{ name: 'user32.dll', isDirectory: false, size: 578560 },
	],
	'C:\\Program Files': [
		{ name: 'Internet Explorer', isDirectory: true, size: 0 },
		{ name: 'Windows Media Player', isDirectory: true, size: 0 },
	],
	'C:\\Documents and Settings': [
		{ name: 'Administrator', isDirectory: true, size: 0 },
		{ name: 'All Users', isDirectory: true, size: 0 },
	],
};

function createDefaultFallbackSource(): ExplorerFsSource {
	return {
		async list(winPath: string): Promise<ExplorerDirEntry[] | null> {
			const normalized = winPath.replace(/\\+$/, '') || 'C:\\';
			const key = normalized.endsWith(':') ? `${normalized}\\` : normalized;
			for (const [k, entries] of Object.entries(DEFAULT_FALLBACK_TREE)) {
				if (k.toLowerCase() === key.toLowerCase()) {
					return entries;
				}
			}
			return [];
		},
	};
}

function resolveEra(presetKey: string): { dataEra: string; wasmEra: number } {
	const key = presetKey.toLowerCase();
	if (key.includes('xp') || key.includes('winxp')) {
		return { dataEra: 'xp', wasmEra: EXPLORER_ERA.XpLunaBlue };
	}
	return { dataEra: 'classic', wasmEra: EXPLORER_ERA.Classic };
}

function getEraTheme(dataEra: string): {
	barBg: string;
	barBorder: string;
	inputBorder: string;
	menuBg: string;
	menuBorder: string;
	menuText: string;
	menuHoverBg: string;
	menuHoverText: string;
	menuDivider: string;
	fontFamily: string;
	btnBg: string;
	btnActiveBg: string;
	btnBorder: string;
} {
	if (dataEra === 'xp') {
		return {
			barBg: 'linear-gradient(180deg, #f4f3ec 0%, #ece9d8 100%)',
			barBorder: '#aca899',
			inputBorder: '#7f9db9',
			menuBg: '#ffffff',
			menuBorder: '#aca899',
			menuText: '#000000',
			menuHoverBg: '#316ac5',
			menuHoverText: '#ffffff',
			menuDivider: '#aca899',
			fontFamily: 'Tahoma, "MS Sans Serif", Arial, sans-serif',
			btnBg: '#ece9d8',
			btnActiveBg: '#c6d8f5',
			btnBorder: '#7f9db9',
		};
	}
	return {
		barBg: '#d4d0c8',
		barBorder: '#808080',
		inputBorder: '#808080',
		menuBg: '#d4d0c8',
		menuBorder: '#808080',
		menuText: '#000000',
		menuHoverBg: '#0a246a',
		menuHoverText: '#ffffff',
		menuDivider: '#808080',
		fontFamily: '"MS Sans Serif", Tahoma, Arial, sans-serif',
		btnBg: '#d4d0c8',
		btnActiveBg: '#b8b4ac',
		btnBorder: '#808080',
	};
}

export function formatExplorerProperties(props: ExplorerItemProperties): string {
	const typeLabel = props.isDirectory ? 'File Folder' : 'File';
	const sizeLabel = props.isDirectory
		? 'Folder'
		: props.size >= 1024
			? `${Math.ceil(props.size / 1024)} KB (${props.size} bytes)`
			: `${props.size} bytes`;
	return `${props.name}\nType: ${typeLabel}\nLocation: ${props.fullPath}\nSize: ${sizeLabel}`;
}

function measureHostSize(el: HTMLElement): { width: number; height: number } {
	const rect = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
	const rawW = rect && rect.width >= 160 ? rect.width : el.clientWidth >= 160 ? el.clientWidth : 640;
	const rawH = rect && rect.height >= 120 ? rect.height : el.clientHeight >= 120 ? el.clientHeight : 420;
	return {
		width: Math.max(160, Math.min(1024, Math.floor(rawW))),
		height: Math.max(120, Math.min(768, Math.floor(rawH))),
	};
}

function keyToVk(ev: KeyboardEvent): number {
	switch (ev.key) {
		case 'Backspace':
			return 0x08;
		case 'Tab':
			return 0x09;
		case 'Enter':
			return 0x0d;
		case 'End':
			return 0x23;
		case 'Home':
			return 0x24;
		case 'ArrowLeft':
			return 0x25;
		case 'ArrowUp':
			return 0x26;
		case 'ArrowRight':
			return 0x27;
		case 'ArrowDown':
			return 0x28;
		default:
			return 0;
	}
}

export async function mountExplorerWasmShell(
	container: HTMLElement,
	options: ExplorerWasmHostOptions = {},
): Promise<MountedExplorerWasmShell> {
	const presetKey = options.presetKey ?? 'winxp';
	const { dataEra, wasmEra } = resolveEra(presetKey);
	const theme = getEraTheme(dataEra);

	const tLoad0 = performance.now();
	const exports = options.exports ?? (await loadExplorerWasm(options.wasmUrl));
	const loadMs = Number((performance.now() - tLoad0).toFixed(3));

	const initialSize = measureHostSize(container);
	const chromeHeightEstimate = 0;
	const explorer = new ExplorerWasmInstance(
		exports,
		initialSize.width,
		Math.max(120, initialSize.height - chromeHeightEstimate),
		wasmEra,
	);
	if (options.initialViewMode !== undefined) {
		explorer.setViewMode(options.initialViewMode);
	}
	const bridge = new ExplorerFsBridge({
		explorer,
		source: options.source ?? createDefaultFallbackSource(),
		onActivateFile: options.onActivateFile,
	});

	const root = document.createElement('div');
	root.setAttribute('data-era', dataEra);
	root.setAttribute('data-explorer-wasm-host', '1');
	root.style.position = 'relative';
	root.style.display = 'flex';
	root.style.flexDirection = 'column';
	root.style.width = '100%';
	root.style.height = '100%';
	root.style.fontFamily = theme.fontFamily;
	root.style.fontSize = '11px';
	root.style.overflow = 'hidden';

	// Overlay the editable DOM address input, Go button, and view-mode buttons directly
	// into the WASM toolbar/address bands (explorer_core.c:1034-1057) so there is only a
	// single address bar instead of a stacked duplicate above the canvas.
	const addressInput = document.createElement('input');
	addressInput.type = 'text';
	addressInput.setAttribute('data-era', dataEra);
	addressInput.setAttribute('data-explorer-address', '1');
	addressInput.setAttribute('aria-label', 'Address');
	addressInput.style.position = 'absolute';
	addressInput.style.boxSizing = 'border-box';
	addressInput.style.minWidth = '60px';
	addressInput.style.padding = '0 5px';
	addressInput.style.border = `1px solid ${theme.inputBorder}`;
	addressInput.style.background = '#ffffff';
	addressInput.style.color = '#000000';
	addressInput.style.fontFamily = theme.fontFamily;
	addressInput.style.fontSize = '11px';
	addressInput.style.lineHeight = '16px';
	addressInput.style.outline = 'none';
	addressInput.style.zIndex = '2';

	const goBtn = document.createElement('button');
	goBtn.type = 'button';
	goBtn.textContent = 'Go';
	goBtn.setAttribute('data-era', dataEra);
	goBtn.style.position = 'absolute';
	goBtn.style.boxSizing = 'border-box';
	goBtn.style.padding = '0 6px';
	goBtn.style.border = `1px solid ${theme.btnBorder}`;
	goBtn.style.background = theme.btnBg;
	goBtn.style.color = '#000000';
	goBtn.style.fontFamily = theme.fontFamily;
	goBtn.style.fontSize = '11px';
	goBtn.style.lineHeight = '16px';
	goBtn.style.cursor = 'pointer';
	goBtn.style.zIndex = '2';

	const viewBtnWrap = document.createElement('div');
	viewBtnWrap.style.position = 'absolute';
	viewBtnWrap.style.display = 'flex';
	viewBtnWrap.style.alignItems = 'center';
	viewBtnWrap.style.gap = '2px';
	viewBtnWrap.style.zIndex = '2';
	const viewModes: Array<{ label: string; mode: number }> = [
		{ label: 'Details', mode: EXPLORER_VIEW_MODE.Details },
		{ label: 'Icons', mode: EXPLORER_VIEW_MODE.Icons },
		{ label: 'List', mode: EXPLORER_VIEW_MODE.List },
	];
	const viewButtons = viewModes.map(({ label, mode }) => {
		const btn = document.createElement('button');
		btn.type = 'button';
		btn.textContent = label;
		btn.setAttribute('data-era', dataEra);
		btn.setAttribute('data-view-mode', String(mode));
		btn.style.height = '21px';
		btn.style.padding = '0 6px';
		btn.style.border = `1px solid ${theme.btnBorder}`;
		btn.style.background = theme.btnBg;
		btn.style.color = '#000000';
		btn.style.fontFamily = theme.fontFamily;
		btn.style.fontSize = '11px';
		btn.style.cursor = 'pointer';
		viewBtnWrap.appendChild(btn);
		return { btn, mode };
	});

	const canvasHost = document.createElement('div');
	canvasHost.style.position = 'relative';
	canvasHost.style.flex = '1 1 auto';
	canvasHost.style.minHeight = '120px';
	canvasHost.style.overflow = 'hidden';

	const canvas = document.createElement('canvas');
	canvas.tabIndex = 0;
	canvas.width = explorer.width();
	canvas.height = explorer.height();
	canvas.setAttribute('data-era', dataEra);
	canvas.setAttribute('data-explorer-wasm', '1');
	canvas.style.display = 'block';
	canvas.style.width = '100%';
	canvas.style.height = '100%';
	canvas.style.outline = 'none';
	canvas.style.imageRendering = 'pixelated';

	canvasHost.appendChild(canvas);
	canvasHost.appendChild(viewBtnWrap);
	canvasHost.appendChild(addressInput);
	canvasHost.appendChild(goBtn);
	root.appendChild(canvasHost);

	container.setAttribute('data-era', dataEra);
	container.replaceChildren(root);

	const ctx = canvas.getContext('2d');
	const metrics: ExplorerWasmHostMetrics = {
		loadMs,
		firstRenderMs: 0,
		lastNavigationMs: 0,
		width: explorer.width(),
		height: explorer.height(),
	};

	const syncToolbarState = (): void => {
		const w = explorer.width();
		const h = explorer.height();
		if (w > 0 && h > 0) {
			const boxW = Math.max(60, w - 110);
			addressInput.style.left = `${(58 / w) * 100}%`;
			addressInput.style.top = `${(37 / h) * 100}%`;
			addressInput.style.width = `${(boxW / w) * 100}%`;
			addressInput.style.height = `${(18 / h) * 100}%`;

			const goX = 58 + boxW + 4;
			const goW = Math.max(32, w - goX - 8);
			goBtn.style.left = `${(goX / w) * 100}%`;
			goBtn.style.top = `${(37 / h) * 100}%`;
			goBtn.style.width = `${(goW / w) * 100}%`;
			goBtn.style.height = `${(18 / h) * 100}%`;

			viewBtnWrap.style.top = `${(6 / h) * 100}%`;
			viewBtnWrap.style.right = `${(8 / w) * 100}%`;
		}
		const activeRoot = explorer.getRoot();
		if (document.activeElement !== addressInput) {
			addressInput.value = activeRoot;
		}
		const activeMode = explorer.getViewMode();
		for (const { btn, mode } of viewButtons) {
			btn.style.background = mode === activeMode ? theme.btnActiveBg : theme.btnBg;
			btn.setAttribute('aria-pressed', mode === activeMode ? 'true' : 'false');
		}
	};

	const present = (): void => {
		if (!ctx) return;
		const w = explorer.width();
		const h = explorer.height();
		if (canvas.width !== w) canvas.width = w;
		if (canvas.height !== h) canvas.height = h;
		metrics.width = w;
		metrics.height = h;
		const fb = explorer.getFramebuffer();
		const imageData = new ImageData(new Uint8ClampedArray(fb), w, h);
		ctx.putImageData(imageData, 0, 0);
		syncToolbarState();
	};

	let contextMenuEl: HTMLDivElement | null = null;
	let dialogEl: HTMLDivElement | null = null;
	let draggingThumb = false;

	const closeContextMenu = (): void => {
		if (contextMenuEl) {
			contextMenuEl.remove();
			contextMenuEl = null;
		}
	};

	const closeDialog = (restoreFocus = true): void => {
		if (dialogEl) {
			dialogEl.remove();
			dialogEl = null;
		}
		if (restoreFocus) {
			canvas.focus();
		}
	};

	const showPropertiesDialog = (props: ExplorerItemProperties): void => {
		if (options.onShowProperties) {
			options.onShowProperties(props);
			return;
		}
		closeDialog(false);
		const dlg = document.createElement('div');
		dlg.setAttribute('data-era', dataEra);
		dlg.setAttribute('data-explorer-properties', '1');
		dlg.setAttribute('role', 'dialog');
		dlg.style.position = 'absolute';
		dlg.style.left = '50%';
		dlg.style.top = '50%';
		dlg.style.transform = 'translate(-50%, -50%)';
		dlg.style.minWidth = '240px';
		dlg.style.padding = '10px 12px';
		dlg.style.background = theme.menuBg;
		dlg.style.border = `1px solid ${theme.menuBorder}`;
		dlg.style.boxShadow = '2px 2px 6px rgba(0,0,0,0.28)';
		dlg.style.color = theme.menuText;
		dlg.style.fontFamily = theme.fontFamily;
		dlg.style.fontSize = '11px';
		dlg.style.zIndex = '20';

		const pre = document.createElement('pre');
		pre.textContent = formatExplorerProperties(props);
		pre.style.margin = '0 0 8px 0';
		pre.style.whiteSpace = 'pre-wrap';
		pre.style.fontFamily = theme.fontFamily;
		dlg.appendChild(pre);

		const okBtn = document.createElement('button');
		okBtn.type = 'button';
		okBtn.textContent = 'OK';
		okBtn.style.padding = '2px 14px';
		okBtn.style.border = `1px solid ${theme.btnBorder}`;
		okBtn.style.background = theme.btnBg;
		okBtn.style.cursor = 'pointer';
		okBtn.addEventListener('click', () => closeDialog(true));
		dlg.appendChild(okBtn);

		root.appendChild(dlg);
		dialogEl = dlg;
		okBtn.focus();
	};

	const openRenameDialog = (idx: number, currentName: string): void => {
		if (options.onRequestRename) {
			void Promise.resolve(options.onRequestRename(idx, currentName)).then(async (nextName) => {
				if (nextName && nextName.trim()) {
					await bridge.renameItem(idx, nextName);
					present();
				}
				canvas.focus();
			});
			return;
		}
		closeDialog(false);
		const dlg = document.createElement('div');
		dlg.setAttribute('data-era', dataEra);
		dlg.setAttribute('data-explorer-rename', '1');
		dlg.setAttribute('role', 'dialog');
		dlg.style.position = 'absolute';
		dlg.style.left = '50%';
		dlg.style.top = '50%';
		dlg.style.transform = 'translate(-50%, -50%)';
		dlg.style.minWidth = '240px';
		dlg.style.padding = '10px 12px';
		dlg.style.background = theme.menuBg;
		dlg.style.border = `1px solid ${theme.menuBorder}`;
		dlg.style.boxShadow = '2px 2px 6px rgba(0,0,0,0.28)';
		dlg.style.color = theme.menuText;
		dlg.style.fontFamily = theme.fontFamily;
		dlg.style.fontSize = '11px';
		dlg.style.zIndex = '20';

		const label = document.createElement('div');
		label.textContent = 'Rename item:';
		label.style.marginBottom = '6px';
		dlg.appendChild(label);

		const input = document.createElement('input');
		input.type = 'text';
		input.value = currentName;
		input.style.width = '100%';
		input.style.boxSizing = 'border-box';
		input.style.marginBottom = '8px';
		input.style.border = `1px solid ${theme.inputBorder}`;
		input.style.padding = '2px 4px';
		input.style.fontFamily = theme.fontFamily;
		input.style.fontSize = '11px';
		dlg.appendChild(input);

		const commit = async (): Promise<void> => {
			const next = input.value.trim();
			closeDialog(true);
			if (next && next !== currentName) {
				await bridge.renameItem(idx, next);
				present();
			}
		};

		input.addEventListener('keydown', (ev: KeyboardEvent) => {
			if (ev.key === 'Enter') {
				ev.preventDefault();
				void commit();
			} else if (ev.key === 'Escape') {
				ev.preventDefault();
				closeDialog(true);
			}
		});

		const btnRow = document.createElement('div');
		btnRow.style.display = 'flex';
		btnRow.style.justifyContent = 'flex-end';
		btnRow.style.gap = '6px';

		const okBtn = document.createElement('button');
		okBtn.type = 'button';
		okBtn.textContent = 'OK';
		okBtn.style.padding = '2px 12px';
		okBtn.style.border = `1px solid ${theme.btnBorder}`;
		okBtn.style.background = theme.btnBg;
		okBtn.addEventListener('click', () => void commit());

		const cancelBtn = document.createElement('button');
		cancelBtn.type = 'button';
		cancelBtn.textContent = 'Cancel';
		cancelBtn.style.padding = '2px 10px';
		cancelBtn.style.border = `1px solid ${theme.btnBorder}`;
		cancelBtn.style.background = theme.btnBg;
		cancelBtn.addEventListener('click', () => closeDialog(true));

		btnRow.appendChild(okBtn);
		btnRow.appendChild(cancelBtn);
		dlg.appendChild(btnRow);

		root.appendChild(dlg);
		dialogEl = dlg;
		input.focus();
		input.select();
	};

	const openItemContextMenu = (idx: number, clientX: number, clientY: number): void => {
		closeContextMenu();
		const rootRect = root.getBoundingClientRect();
		const menu = document.createElement('div');
		menu.setAttribute('data-era', dataEra);
		menu.setAttribute('data-explorer-context-menu', '1');
		menu.setAttribute('role', 'menu');
		menu.style.position = 'absolute';
		menu.style.left = `${Math.max(4, Math.floor(clientX - rootRect.left))}px`;
		menu.style.top = `${Math.max(4, Math.floor(clientY - rootRect.top))}px`;
		menu.style.minWidth = '132px';
		menu.style.padding = '2px 0';
		menu.style.background = theme.menuBg;
		menu.style.border = `1px solid ${theme.menuBorder}`;
		menu.style.boxShadow = '2px 2px 4px rgba(0,0,0,0.22)';
		menu.style.fontFamily = theme.fontFamily;
		menu.style.fontSize = '11px';
		menu.style.zIndex = '15';

		const items: Array<{ label: string; dividerBefore?: boolean; action: () => void }> = [
			{
				label: 'Open',
				action: () => {
					closeContextMenu();
					void bridge.openItem(idx).then((res) => {
						metrics.lastNavigationMs = res.navigationMs;
						present();
						options.onStatus?.(`${res.root} (${res.itemCount} objects)`);
						canvas.focus();
					});
				},
			},
			{
				label: 'Rename',
				dividerBefore: true,
				action: () => {
					closeContextMenu();
					openRenameDialog(idx, explorer.getItemName(idx));
				},
			},
			{
				label: 'Delete',
				action: () => {
					closeContextMenu();
					void bridge.deleteItem(idx).then(() => {
						present();
						options.onStatus?.(`${explorer.getRoot()} (${explorer.getItemCount()} objects)`);
						canvas.focus();
					});
				},
			},
			{
				label: 'Properties',
				dividerBefore: true,
				action: () => {
					closeContextMenu();
					const props = bridge.getItemProperties(idx);
					if (props) showPropertiesDialog(props);
				},
			},
		];

		for (const item of items) {
			if (item.dividerBefore) {
				const div = document.createElement('div');
				div.style.height = '1px';
				div.style.margin = '2px 4px';
				div.style.background = theme.menuDivider;
				menu.appendChild(div);
			}
			const btn = document.createElement('button');
			btn.type = 'button';
			btn.textContent = item.label;
			btn.setAttribute('role', 'menuitem');
			btn.style.display = 'block';
			btn.style.width = '100%';
			btn.style.textAlign = 'left';
			btn.style.padding = '3px 14px';
			btn.style.border = 'none';
			btn.style.background = 'transparent';
			btn.style.color = theme.menuText;
			btn.style.fontFamily = theme.fontFamily;
			btn.style.fontSize = '11px';
			btn.style.cursor = 'pointer';
			btn.addEventListener('mouseenter', () => {
				btn.style.background = theme.menuHoverBg;
				btn.style.color = theme.menuHoverText;
			});
			btn.addEventListener('mouseleave', () => {
				btn.style.background = 'transparent';
				btn.style.color = theme.menuText;
			});
			btn.addEventListener('click', (ev: MouseEvent) => {
				ev.preventDefault();
				item.action();
			});
			menu.appendChild(btn);
		}

		menu.addEventListener('contextmenu', (ev: MouseEvent) => {
			ev.preventDefault();
		});
		root.appendChild(menu);
		contextMenuEl = menu;
	};

	const navigateTo = async (winPath: string): Promise<void> => {
		const res = await bridge.loadDirectory(winPath, true);
		metrics.lastNavigationMs = res.navigationMs;
		addressInput.value = res.root;
		present();
		options.onStatus?.(`${res.root} (${res.itemCount} objects)`);
		canvas.focus();
	};

	const setViewMode = (mode: number): void => {
		explorer.setViewMode(mode);
		explorer.render();
		present();
	};

	const resizeToHost = (): void => {
		const next = measureHostSize(canvasHost);
		if (next.width !== explorer.width() || next.height !== explorer.height()) {
			explorer.resize(next.width, next.height);
			explorer.render();
			present();
		}
	};

	const initNav = await bridge.loadDirectory(options.initialRoot ?? 'C:\\');
	resizeToHost();
	const tRender0 = performance.now();
	explorer.render();
	present();
	addressInput.value = initNav.root;
	metrics.firstRenderMs = Number((performance.now() - tRender0).toFixed(3));
	metrics.lastNavigationMs = initNav.navigationMs;
	options.onStatus?.(`${initNav.root} (${initNav.itemCount} objects)`);

	const canvasCoords = (ev: MouseEvent | WheelEvent | PointerEvent): { x: number; y: number } => {
		const rect = canvas.getBoundingClientRect();
		const scaleX = rect.width > 0 ? explorer.width() / rect.width : 1;
		const scaleY = rect.height > 0 ? explorer.height() / rect.height : 1;
		return {
			x: Math.floor((ev.clientX - rect.left) * scaleX),
			y: Math.floor((ev.clientY - rect.top) * scaleY),
		};
	};

	const onAddressKeyDown = (ev: KeyboardEvent): void => {
		if (ev.key === 'Enter') {
			ev.preventDefault();
			void navigateTo(addressInput.value);
		} else if (ev.key === 'Escape') {
			ev.preventDefault();
			addressInput.value = explorer.getRoot();
			canvas.focus();
		}
	};

	const onGoClick = (): void => {
		void navigateTo(addressInput.value);
	};

	const viewBtnHandlers = viewButtons.map(({ btn, mode }) => {
		const handler = (): void => {
			setViewMode(mode);
			canvas.focus();
		};
		btn.addEventListener('click', handler);
		return { btn, handler };
	});

	const onPointerDown = (ev: PointerEvent): void => {
		if (ev.button !== 0) return;
		closeContextMenu();
		const { x, y } = canvasCoords(ev);
		const thumb = explorer.getScrollbarThumb();
		if (
			thumb.visible &&
			x >= explorer.width() - 16 &&
			y >= thumb.y &&
			y < thumb.y + thumb.h
		) {
			draggingThumb = true;
		}
	};

	const onPointerMove = (ev: PointerEvent): void => {
		if (!draggingThumb) return;
		const { y } = canvasCoords(ev);
		if (bridge.handleScrollDrag(y) !== 0) {
			present();
		}
	};

	const onPointerUp = (): void => {
		draggingThumb = false;
	};

	const onClick = (ev: MouseEvent): void => {
		closeContextMenu();
		canvas.focus();
		const { x, y } = canvasCoords(ev);
		void bridge.handleClick(x, y).then((res) => {
			metrics.lastNavigationMs = res.navigationMs;
			present();
			options.onStatus?.(`${res.root} (${res.itemCount} objects)`);
		});
	};

	const onDblClick = (ev: MouseEvent): void => {
		closeContextMenu();
		const { x, y } = canvasCoords(ev);
		void bridge.handleDoubleClick(x, y).then((res) => {
			metrics.lastNavigationMs = res.navigationMs;
			present();
			options.onStatus?.(`${res.root} (${res.itemCount} objects)`);
		});
	};

	const onWheel = (ev: WheelEvent): void => {
		ev.preventDefault();
		const delta = ev.deltaMode === 1 ? ev.deltaY * 20 : Math.sign(ev.deltaY) * Math.max(20, Math.abs(Math.round(ev.deltaY * 0.5)));
		if (bridge.handleWheel(delta) !== 0) {
			present();
		}
	};

	const onKeyDown = (ev: KeyboardEvent): void => {
		if (ev.key === 'Escape' && contextMenuEl) {
			ev.preventDefault();
			closeContextMenu();
			canvas.focus();
			return;
		}
		const vk = keyToVk(ev);
		if (vk === 0) return;
		ev.preventDefault();
		void bridge.handleKey(vk).then((res) => {
			metrics.lastNavigationMs = res.navigationMs;
			present();
			options.onStatus?.(`${res.root} (${res.itemCount} objects)`);
		});
	};

	// Suppress native browser context menu on both host and canvas.
	const onRootContextMenu = (ev: MouseEvent): void => {
		ev.preventDefault();
	};

	const onCanvasContextMenu = (ev: MouseEvent): void => {
		ev.preventDefault();
		const { x, y } = canvasCoords(ev);
		const idx = explorer.hitTestItem(x, y);
		if (idx >= 0) {
			void bridge.handleClick(x, y).then(() => {
				present();
				openItemContextMenu(idx, ev.clientX, ev.clientY);
			});
		} else {
			closeContextMenu();
		}
	};

	addressInput.addEventListener('keydown', onAddressKeyDown);
	goBtn.addEventListener('click', onGoClick);
	root.addEventListener('contextmenu', onRootContextMenu);
	canvas.addEventListener('pointerdown', onPointerDown);
	window.addEventListener('pointermove', onPointerMove);
	window.addEventListener('pointerup', onPointerUp);
	canvas.addEventListener('click', onClick);
	canvas.addEventListener('dblclick', onDblClick);
	canvas.addEventListener('wheel', onWheel, { passive: false });
	canvas.addEventListener('keydown', onKeyDown);
	canvas.addEventListener('contextmenu', onCanvasContextMenu);

	let resizeObserver: ResizeObserver | null = null;
	if (typeof ResizeObserver !== 'undefined') {
		resizeObserver = new ResizeObserver(() => resizeToHost());
		resizeObserver.observe(canvasHost);
	}

	return {
		root,
		addressInput,
		canvas,
		bridge,
		explorer,
		metrics,
		navigateTo,
		setViewMode,
		async refresh(): Promise<void> {
			const res = await bridge.loadDirectory(explorer.getRoot(), false);
			metrics.lastNavigationMs = res.navigationMs;
			present();
			options.onStatus?.(`${res.root} (${res.itemCount} objects)`);
		},
		dispose(): void {
			closeContextMenu();
			closeDialog(false);
			resizeObserver?.disconnect();
			addressInput.removeEventListener('keydown', onAddressKeyDown);
			goBtn.removeEventListener('click', onGoClick);
			for (const { btn, handler } of viewBtnHandlers) {
				btn.removeEventListener('click', handler);
			}
			root.removeEventListener('contextmenu', onRootContextMenu);
			canvas.removeEventListener('pointerdown', onPointerDown);
			window.removeEventListener('pointermove', onPointerMove);
			window.removeEventListener('pointerup', onPointerUp);
			canvas.removeEventListener('click', onClick);
			canvas.removeEventListener('dblclick', onDblClick);
			canvas.removeEventListener('wheel', onWheel);
			canvas.removeEventListener('keydown', onKeyDown);
			canvas.removeEventListener('contextmenu', onCanvasContextMenu);
			explorer.dispose();
		},
	};
}
