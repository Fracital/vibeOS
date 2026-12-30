import './legacyEdge.css';
import type { DesktopAPI, DesktopWindow, StompControllerInstance, StompFrame } from './types';
import { assetUrl } from './types';
import { getStompController, stompFetch } from './browser';

// ============================================================================
// Strict Rust vibe-edge.wasm Bridge (no TS state fallback)
// ============================================================================

export type EdgeTheme = 'Light' | 'Dark';
export type EdgeHubSection = 'favorites' | 'reading' | 'books' | 'history' | 'downloads';
export type EdgeSettingsSection = 'general' | 'privacy' | 'passwords' | 'advanced' | 'about';
export type EdgeDevToolsPanel = 'elements' | 'console' | 'network' | 'sources' | 'performance';
export type EdgeSearchEngine = 'Bing' | 'DuckDuckGo' | 'Google' | 'Wikipedia';

export interface EdgeFavorite {
	id: string;
	title: string;
	url: string;
	createdAt: number;
}

export interface EdgeHistoryItem {
	id: string;
	title: string;
	url: string;
	visitedAt: number;
}

export interface EdgeDownloadItem {
	id: string;
	fileName: string;
	url: string;
	bytes: number;
	status: 'Completed' | 'In progress' | 'Failed';
	timestamp: number;
}

export interface EdgeAsideGroup {
	id: string;
	createdAt: number;
	tabs: Array<{ title: string; url: string }>;
}

export interface EdgeConsoleEntry {
	id: number;
	level: 'log' | 'info' | 'warn' | 'error' | 'input' | 'result';
	text: string;
	timestamp: number;
}

export interface EdgeNetworkRecord {
	id: number;
	method: string;
	url: string;
	status: number;
	type: string;
	sizeBytes: number;
	durationMs: number;
	via: 'stomp-frame' | 'stomp-fetch' | 'builtin';
	timestamp: number;
}

export interface EdgeTabSnapshot {
	id: number;
	title: string;
	url: string;
	pinned: boolean;
	muted: boolean;
	loading: boolean;
	readingView: boolean;
	isPdf: boolean;
}

export interface EdgeEngineSnapshot {
	theme: EdgeTheme;
	inPrivate: boolean;
	showFavoritesBar: boolean;
	showHomeButton: boolean;
	searchEngine: EdgeSearchEngine;
	openWith: string;
	newTabWith: string;
	doNotTrack: boolean;
	blockPopups: boolean;
	savePasswords: boolean;
	saveForms: boolean;
	zoomPct: number;
	activeTabId: number;
	tabs: EdgeTabSnapshot[];
	favorites: EdgeFavorite[];
	readingList: EdgeFavorite[];
	history: EdgeHistoryItem[];
	downloads: EdgeDownloadItem[];
	asideGroups: EdgeAsideGroup[];
	devtoolsOpen: boolean;
	devtoolsDock: 'bottom' | 'right';
	devtoolsPanel: EdgeDevToolsPanel;
}

interface VibeEdgeWasmExports {
	memory?: WebAssembly.Memory;
	edge_init?: () => number;
	edge_dispatch?: (ptr: number, len: number) => number;
	edge_snapshot?: () => number;
	edge_alloc?: (size: number) => number;
	edge_free?: (ptr: number, size: number) => void;
	edge_dealloc?: (ptr: number, size: number) => void;
	edge_last_len?: () => number;
}

interface RustEdgeSettingsSnapshot {
	search_provider?: string;
	show_favorites_bar?: boolean;
	show_home_button?: boolean;
	send_do_not_track?: boolean;
	block_popups?: boolean;
	offer_to_save_passwords?: boolean;
	save_form_entries?: boolean;
}

interface RustBrowserItem {
	title?: string;
	url?: string;
	icon?: string;
	token?: string;
	folder?: string;
	added?: number;
}

interface RustDownloadItem {
	id?: string;
	title?: string;
	source_url?: string;
	added?: number;
	state?: string;
	bytes_received?: number;
	total_bytes?: number;
}

interface RustEdgeAppSnapshot {
	theme?: EdgeTheme;
	is_private?: boolean;
	current_tab_id?: string | null;
	tabs?: Array<{ id?: string; address?: string; title?: string; is_pinned?: boolean; is_muted?: boolean }>;
	favorites?: RustBrowserItem[];
	reading_list?: RustBrowserItem[];
	history?: RustBrowserItem[];
	downloads?: RustDownloadItem[];
	set_aside_tabs?: RustBrowserItem[];
	settings?: RustEdgeSettingsSnapshot;
	devtools_open?: boolean;
	devtools_panel?: string;
}

export interface WasmDispatchResponse {
	ok: boolean;
	error?: string | null;
	effects?: unknown[];
	data?: Record<string, unknown> | null;
	snapshot?: RustEdgeAppSnapshot;
}

const VALID_SEARCH_ENGINES = new Set<EdgeSearchEngine>(['Bing', 'DuckDuckGo', 'Google', 'Wikipedia']);
const VALID_DEVTOOLS_PANELS = new Set<EdgeDevToolsPanel>(['elements', 'console', 'network', 'sources', 'performance']);

function toRustDevToolsPanel(panel: string): string {
	switch (panel.toLowerCase()) {
		case 'console':
			return 'Console';
		case 'network':
			return 'Network';
		case 'sources':
			return 'Sources';
		case 'performance':
			return 'Performance';
		default:
			return 'Elements';
	}
}

export function evalDevToolsJs(
	code: string,
	context: {
		location: string;
		title: string;
		tabs: number;
		contentWindow?: (Window & { eval?: (s: string) => unknown }) | null;
	}
): unknown {
	try {
		if (context.contentWindow && typeof context.contentWindow.eval === 'function') {
			return context.contentWindow.eval(code);
		}
	} catch (err) {
		if (!(err instanceof DOMException && err.name === 'SecurityError')) {
			throw err;
		}
	}
	try {
		const exprFn = new Function('location', 'title', 'tabs', `return (${code});`);
		return exprFn(context.location, context.title, context.tabs);
	} catch (err) {
		if (!(err instanceof SyntaxError)) {
			throw err;
		}
		const stmtFn = new Function('location', 'title', 'tabs', code);
		return stmtFn(context.location, context.title, context.tabs);
	}
}

export class VibeEdgeEngineBridge {
	private wasmExports: VibeEdgeWasmExports | null = null;
	private wasmLoaded = false;
	private wasmError: string | null = null;
	private wasmStatusText = 'Loading vibe-edge.wasm...';
	private state: EdgeEngineSnapshot;
	private tsTabToRustGuid = new Map<number, string>();
	private pendingTabs: Array<{ id: number; url: string }> = [];

	constructor(inPrivate: boolean) {
		this.state = {
			theme: inPrivate ? 'Dark' : 'Light',
			inPrivate,
			showFavoritesBar: false,
			showHomeButton: true,
			searchEngine: 'Bing',
			openWith: 'Previous pages',
			newTabWith: 'Top sites and suggested content',
			doNotTrack: false,
			blockPopups: true,
			savePasswords: true,
			saveForms: true,
			zoomPct: 100,
			activeTabId: 0,
			tabs: [],
			favorites: [],
			readingList: [],
			history: [],
			downloads: [],
			asideGroups: [],
			devtoolsOpen: false,
			devtoolsDock: 'bottom',
			devtoolsPanel: 'elements',
		};
	}

	private freeWasmPtr(ptr: number, size: number): void {
		if (!ptr || size <= 0 || !this.wasmExports) return;
		if (typeof this.wasmExports.edge_free === 'function') {
			this.wasmExports.edge_free(ptr, size);
		} else if (typeof this.wasmExports.edge_dealloc === 'function') {
			this.wasmExports.edge_dealloc(ptr, size);
		}
	}

	private readLengthPrefixedJson<T>(ptr: number): T | null {
		if (!ptr || !this.wasmExports?.memory) return null;
		let payloadLen = 0;
		try {
			const buf = this.wasmExports.memory.buffer;
			if (ptr < 0 || ptr + 4 > buf.byteLength) return null;
			payloadLen = new DataView(buf, ptr, 4).getUint32(0, true);
			if (ptr + 4 + payloadLen > buf.byteLength) return null;
			const slice = new Uint8Array(buf, ptr + 4, payloadLen);
			const text = new TextDecoder().decode(slice);
			return JSON.parse(text) as T;
		} catch {
			return null;
		} finally {
			this.freeWasmPtr(ptr, 4 + payloadLen);
		}
	}

	private applyRustSnapshot(rust: RustEdgeAppSnapshot): void {
		if (rust.theme === 'Light' || rust.theme === 'Dark') {
			this.state.theme = rust.theme;
		}
		if (rust.settings) {
			if (typeof rust.settings.show_favorites_bar === 'boolean') {
				this.state.showFavoritesBar = rust.settings.show_favorites_bar;
			}
			if (typeof rust.settings.show_home_button === 'boolean') {
				this.state.showHomeButton = rust.settings.show_home_button;
			}
			if (typeof rust.settings.send_do_not_track === 'boolean') {
				this.state.doNotTrack = rust.settings.send_do_not_track;
			}
			if (typeof rust.settings.block_popups === 'boolean') {
				this.state.blockPopups = rust.settings.block_popups;
			}
			if (typeof rust.settings.offer_to_save_passwords === 'boolean') {
				this.state.savePasswords = rust.settings.offer_to_save_passwords;
			}
			if (typeof rust.settings.save_form_entries === 'boolean') {
				this.state.saveForms = rust.settings.save_form_entries;
			}
			if (
				typeof rust.settings.search_provider === 'string' &&
				VALID_SEARCH_ENGINES.has(rust.settings.search_provider as EdgeSearchEngine)
			) {
				this.state.searchEngine = rust.settings.search_provider as EdgeSearchEngine;
			}
		}
		if (typeof rust.devtools_open === 'boolean') {
			this.state.devtoolsOpen = rust.devtools_open;
		}
		if (typeof rust.devtools_panel === 'string') {
			const lower = rust.devtools_panel.toLowerCase() as EdgeDevToolsPanel;
			if (VALID_DEVTOOLS_PANELS.has(lower)) {
				this.state.devtoolsPanel = lower;
			}
		}
		if (Array.isArray(rust.favorites)) {
			this.state.favorites = rust.favorites.map((item, idx) => ({
				id: item.url ? `fav-${item.url}` : `fav-${idx}`,
				title: item.title || item.url || '',
				url: item.url || '',
				createdAt: typeof item.added === 'number' ? item.added * 1000 : Date.now(),
			}));
		}
		if (Array.isArray(rust.reading_list)) {
			this.state.readingList = rust.reading_list.map((item, idx) => ({
				id: item.url ? `rl-${item.url}` : `rl-${idx}`,
				title: item.title || item.url || '',
				url: item.url || '',
				createdAt: typeof item.added === 'number' ? item.added * 1000 : Date.now(),
			}));
		}
		if (Array.isArray(rust.history)) {
			this.state.history = rust.history.map((item, idx) => ({
				id: `hist-${item.added ?? 0}-${idx}`,
				title: item.title || item.url || '',
				url: item.url || '',
				visitedAt: typeof item.added === 'number' ? item.added * 1000 : Date.now(),
			}));
		}
		if (Array.isArray(rust.downloads)) {
			this.state.downloads = rust.downloads.map((item, idx) => ({
				id: item.id || `dl-${idx}`,
				fileName: item.title || fileNameFromUrl(item.source_url || ''),
				url: item.source_url || '',
				bytes: typeof item.bytes_received === 'number' ? item.bytes_received : 0,
				status:
					item.state === 'Completed'
						? 'Completed'
						: item.state === 'Failed' || item.state === 'Canceled' || item.state === 'Missing'
							? 'Failed'
							: 'In progress',
				timestamp: typeof item.added === 'number' ? item.added * 1000 : Date.now(),
			}));
		}
		if (Array.isArray(rust.set_aside_tabs)) {
			if (rust.set_aside_tabs.length === 0) {
				this.state.asideGroups = [];
			} else {
				const grouped = new Map<string, EdgeAsideGroup>();
				for (const item of rust.set_aside_tabs) {
					const key = item.folder || String(item.added ?? 0);
					let group = grouped.get(key);
					if (!group) {
						group = {
							id: `aside-${key}`,
							createdAt: typeof item.added === 'number' ? item.added * 1000 : Date.now(),
							tabs: [],
						};
						grouped.set(key, group);
					}
					group.tabs.push({ title: item.title || item.url || '', url: item.url || '' });
				}
				this.state.asideGroups = Array.from(grouped.values());
			}
		}
	}

	private callWasmDispatch(cmdObj: Record<string, unknown>): WasmDispatchResponse | null {
		if (
			!this.wasmExports?.memory ||
			typeof this.wasmExports.edge_dispatch !== 'function' ||
			typeof this.wasmExports.edge_alloc !== 'function'
		) {
			return null;
		}
		const encoded = new TextEncoder().encode(JSON.stringify(cmdObj));
		const inPtr = encoded.length > 0 ? this.wasmExports.edge_alloc(encoded.length) : 0;
		if (encoded.length > 0 && !inPtr) return null;
		let outPtr = 0;
		try {
			if (encoded.length > 0) {
				new Uint8Array(this.wasmExports.memory.buffer, inPtr, encoded.length).set(encoded);
			}
			outPtr = this.wasmExports.edge_dispatch(inPtr, encoded.length);
		} finally {
			if (inPtr) this.freeWasmPtr(inPtr, encoded.length);
		}
		const resp = this.readLengthPrefixedJson<WasmDispatchResponse>(outPtr);
		if (resp?.snapshot) {
			this.applyRustSnapshot(resp.snapshot);
		}
		return resp;
	}

	private resolveRustTabId(rawId: unknown): string | undefined {
		if (typeof rawId === 'string' && rawId) return rawId;
		if (typeof rawId === 'number') return this.tsTabToRustGuid.get(rawId);
		return undefined;
	}

	private buildEdgeCommand(action: string, payload?: Record<string, unknown>): Record<string, unknown> {
		const tabId = this.resolveRustTabId(payload?.tab_id ?? payload?.id);
		switch (action) {
			case 'new_tab':
				return {
					cmd: 'new_tab',
					url: typeof payload?.url === 'string' && payload.url !== START_URL ? payload.url : null,
					activate: payload?.activate !== false,
				};
			case 'select_tab':
			case 'switch_tab':
				return tabId ? { cmd: 'switch_tab', tab_id: tabId } : { cmd: 'get_snapshot' };
			case 'close_tab':
				return { cmd: 'close_tab', ...(tabId ? { tab_id: tabId } : {}) };
			case 'pin_tab':
				return { cmd: 'pin_tab', ...(tabId ? { tab_id: tabId } : {}) };
			case 'mute_tab':
				return { cmd: 'mute_tab', ...(tabId ? { tab_id: tabId } : {}) };
			case 'navigate':
				return {
					cmd: 'navigate',
					input: String(payload?.input ?? payload?.url ?? ''),
					...(tabId ? { tab_id: tabId } : {}),
				};
			case 'navigation_completed':
				return {
					cmd: 'navigation_completed',
					...(tabId ? { tab_id: tabId } : {}),
					url: String(payload?.url ?? ''),
					title: String(payload?.title ?? ''),
					success: payload?.success !== false,
				};
			case 'set_tabs_aside':
				return { cmd: 'set_tabs_aside' };
			case 'restore_aside_tab':
				return { cmd: 'restore_aside_tab', url: String(payload?.url ?? '') };
			case 'restore_all_aside_tabs':
				return { cmd: 'restore_all_aside_tabs' };
			case 'set_theme':
				return { cmd: 'set_theme', theme: payload?.theme === 'Dark' ? 'Dark' : 'Light' };
			case 'toggle_favorites_bar':
				return { cmd: 'toggle_favorites_bar' };
			case 'toggle_home_button':
				return { cmd: 'toggle_home_button' };
			case 'clear_browsing_data':
				return { cmd: 'clear_browsing_data' };
			case 'set_search_engine':
				return {
					cmd: 'update_settings',
					patch: { search_provider: String(payload?.engine ?? 'Bing') },
				};
			case 'add_favorite':
				return {
					cmd: 'add_favorite',
					title: String(payload?.title ?? ''),
					url: String(payload?.url ?? ''),
				};
			case 'remove_favorite':
				return { cmd: 'remove_favorite', url: String(payload?.url ?? '') };
			case 'toggle_reading_list':
				return {
					cmd: 'toggle_reading_list',
					title: String(payload?.title ?? ''),
					url: String(payload?.url ?? ''),
				};
			case 'toggle_devtools':
			case 'devtools_toggle':
				return { cmd: 'devtools_toggle' };
			case 'devtools_select_panel':
				return {
					cmd: 'devtools_select_panel',
					panel: toRustDevToolsPanel(String(payload?.panel ?? 'elements')),
				};
			case 'devtools_eval':
				return {
					cmd: 'devtools_eval',
					expression: String(payload?.expression ?? payload?.code ?? ''),
				};
			case 'open_find':
				return { cmd: 'open_find' };
			case 'close_find':
				return { cmd: 'close_find' };
			case 'find_query':
				return {
					cmd: 'find_query',
					query: String(payload?.query ?? ''),
					...(payload?.page_text !== undefined ? { page_text: String(payload.page_text) } : {}),
				};
			case 'find_step':
				return { cmd: 'find_step', backwards: Boolean(payload?.backwards) };
			default:
				return { cmd: action, ...(payload ?? {}) };
		}
	}

	async initWasm(preloadedExports?: VibeEdgeWasmExports): Promise<void> {
		try {
			let exports: VibeEdgeWasmExports;
			if (preloadedExports) {
				exports = preloadedExports;
			} else {
				const url = assetUrl('/vibedos-wasm/vibe-edge.wasm');
				const res = await fetch(url);
				if (!res.ok) {
					throw new Error(`HTTP ${res.status} ${res.statusText || 'fetching vibe-edge.wasm'}`.trim());
				}
				const contentType = res.headers.get('content-type') || '';
				if (contentType.includes('text/html')) {
					throw new Error(`Expected application/wasm for ${url}, got ${contentType}`);
				}
				const bytes = await res.arrayBuffer();
				if (bytes.byteLength < 8) {
					throw new Error(`Truncated vibe-edge.wasm (${bytes.byteLength} bytes)`);
				}
				const magic = new Uint8Array(bytes, 0, 4);
				if (magic[0] !== 0x00 || magic[1] !== 0x61 || magic[2] !== 0x73 || magic[3] !== 0x6d) {
					throw new Error(`Invalid WASM magic header in ${url}`);
				}
				const { instance } = await WebAssembly.instantiate(bytes, {
					env: {
						edge_host_log: () => {},
					},
				});
				exports = instance.exports as unknown as VibeEdgeWasmExports;
			}
			if (typeof exports.edge_init === 'function') {
				const ok = exports.edge_init();
				if (ok === 0) {
					throw new Error('vibe-edge.wasm edge_init() returned 0');
				}
			}
			if (
				!exports.memory ||
				typeof exports.edge_alloc !== 'function' ||
				typeof exports.edge_dispatch !== 'function' ||
				typeof exports.edge_snapshot !== 'function'
			) {
				throw new Error('vibe-edge.wasm is missing required exports (memory, edge_alloc, edge_dispatch, edge_snapshot)');
			}
			this.wasmExports = exports;
			this.wasmLoaded = true;
			this.wasmError = null;
			this.wasmStatusText = 'Rust vibe-edge.wasm active';

			if (this.state.theme === 'Dark') {
				this.callWasmDispatch({ cmd: 'set_theme', theme: 'Dark' });
			}
			const snapPtr = exports.edge_snapshot();
			const initialSnap = this.readLengthPrefixedJson<RustEdgeAppSnapshot>(snapPtr);
			if (!initialSnap) {
				throw new Error('vibe-edge.wasm edge_snapshot() returned invalid JSON');
			}
			if (this.pendingTabs.length > 0) {
				const first = this.pendingTabs[0];
				const initialRustGuid = initialSnap.tabs?.[0]?.id ?? initialSnap.current_tab_id ?? undefined;
				if (initialRustGuid) {
					this.tsTabToRustGuid.set(first.id, initialRustGuid);
					if (first.url && first.url !== START_URL) {
						this.callWasmDispatch({ cmd: 'navigate', input: first.url, tab_id: initialRustGuid });
					}
				}
				for (let i = 1; i < this.pendingTabs.length; i++) {
					const pending = this.pendingTabs[i];
					const resp = this.callWasmDispatch({
						cmd: 'new_tab',
						url: pending.url !== START_URL ? pending.url : null,
						activate: true,
					});
					if (resp?.data?.tab_id) {
						this.tsTabToRustGuid.set(pending.id, String(resp.data.tab_id));
					}
				}
				this.pendingTabs.length = 0;
			}
			this.applyRustSnapshot(initialSnap);
		} catch (err) {
			this.wasmExports = null;
			this.wasmLoaded = false;
			this.pendingTabs.length = 0;
			const msg = err instanceof Error ? err.message : String(err);
			this.wasmError = msg;
			this.wasmStatusText = `vibe-edge.wasm error: ${msg}`;
			console.error(`[vibe-edge] failed to load /vibedos-wasm/vibe-edge.wasm: ${msg}`);
			throw err;
		}
	}

	isWasmActive(): boolean {
		return this.wasmLoaded;
	}

	getLoadError(): string | null {
		return this.wasmError;
	}

	statusLabel(): string {
		return this.wasmStatusText;
	}

	snapshot(): EdgeEngineSnapshot {
		if (this.wasmError) {
			throw new Error(`vibe-edge.wasm unavailable: ${this.wasmError}`);
		}
		if (this.wasmLoaded) {
			if (!this.wasmExports || typeof this.wasmExports.edge_snapshot !== 'function') {
				const msg = 'vibe-edge.wasm edge_snapshot export is missing';
				this.wasmError = msg;
				this.wasmStatusText = `vibe-edge.wasm error: ${msg}`;
				throw new Error(msg);
			}
			const ptr = this.wasmExports.edge_snapshot();
			const rustSnap = this.readLengthPrefixedJson<RustEdgeAppSnapshot>(ptr);
			if (!rustSnap) {
				const msg = 'vibe-edge.wasm edge_snapshot() returned invalid JSON';
				this.wasmError = msg;
				this.wasmStatusText = `vibe-edge.wasm error: ${msg}`;
				throw new Error(msg);
			}
			this.applyRustSnapshot(rustSnap);
		}
		return this.state;
	}

	dispatch(action: string, payload?: Record<string, unknown>): WasmDispatchResponse | null {
		if (this.wasmError) {
			throw new Error(`vibe-edge.wasm unavailable: ${this.wasmError}`);
		}
		if (!this.wasmLoaded) {
			if (action === 'new_tab' && typeof payload?.id === 'number') {
				this.pendingTabs.push({ id: payload.id, url: String(payload.url ?? START_URL) });
			}
			return null;
		}
		const cmd = this.buildEdgeCommand(action, payload);
		const resp = this.callWasmDispatch(cmd);
		if (!resp) {
			const msg = `vibe-edge.wasm edge_dispatch(${action}) returned invalid JSON`;
			this.wasmError = msg;
			this.wasmStatusText = `vibe-edge.wasm error: ${msg}`;
			throw new Error(msg);
		}
		if (action === 'new_tab' && typeof payload?.id === 'number' && resp.data?.tab_id) {
			this.tsTabToRustGuid.set(payload.id, String(resp.data.tab_id));
		} else if (action === 'close_tab' && typeof payload?.id === 'number') {
			this.tsTabToRustGuid.delete(payload.id);
		}
		return resp;
	}
}

// ============================================================================
// Crisp EdgeHTML / Segoe MDL2-style SVG Icons
// ============================================================================

const ICON_SVG: Record<string, string> = {
	edgeLogo: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none"><path d="M21.2 13.4c.1-.5.2-1.1.2-1.7 0-5.1-4.1-9.2-9.4-9.2-4.7 0-8.6 3.3-9.3 7.8 1.5-1.9 4.2-3.2 7.2-3.2 3.4 0 5.7 1.6 5.7 3.7 0 .8-.3 1.4-.9 1.8H8.6c.4 2.4 2.6 4.1 5.6 4.1 2.1 0 4-.6 5.5-1.7l-.9 3.6c-1.6 1-3.8 1.6-6.2 1.6-5.5 0-9.6-3.7-9.6-8.9 0-5.4 4.3-9.5 9.8-9.5 5.6 0 9.4 3.8 9.4 9.2 0 .9-.1 1.7-.3 2.4h-.7z" fill="#0078D7"/></svg>`,
	showAside: `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.2"><rect x="2" y="4" width="9" height="9"/><path d="M5 4V2h9v9h-2"/></svg>`,
	setAside: `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.2"><rect x="5" y="3" width="9" height="10"/><path d="M9 8H2m0 0l2.5-2.5M2 8l2.5 2.5"/></svg>`,
	plus: `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M8 2.5v11M2.5 8h11"/></svg>`,
	chevronDown: `<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M3.5 6l4.5 4.5L12.5 6"/></svg>`,
	chevronRight: `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M6 3.5l4.5 4.5L6 12.5"/></svg>`,
	back: `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M13 8H3.5m0 0l4-4M3.5 8l4 4"/></svg>`,
	forward: `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M3 8h9.5m0 0l-4-4m4 4l-4 4"/></svg>`,
	reload: `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M13 8a5 5 0 1 1-1.3-3.4M13 2.5v2.8h-2.8"/></svg>`,
	stop: `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M4 4l8 8M12 4l-8 8"/></svg>`,
	home: `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M2.5 7.5L8 2.5l5.5 5v6H9.8V9.8H6.2v3.7H2.5v-6z"/></svg>`,
	lock: `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3"><rect x="3.5" y="7" width="9" height="6.5" rx="0.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/></svg>`,
	globe: `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.2"><circle cx="8" cy="8" r="5.8"/><path d="M2.5 8h11M8 2.2c1.6 1.7 2.4 3.7 2.4 5.8S9.6 12.1 8 13.8M8 2.2C6.4 3.9 5.6 5.9 5.6 8s.8 4.1 2.4 5.8"/></svg>`,
	readingView: `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.2"><path d="M2 3.5h4.5c1 0 1.5.5 1.5 1.3v8c-.5-.6-1.2-.8-2-.8H2V3.5zM14 3.5H9.5c-1 0-1.5.5-1.5 1.3v8c.5-.6 1.2-.8 2-.8H14V3.5z"/></svg>`,
	star: `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.2"><path d="M8 2l1.8 3.8 4.2.5-3.1 2.9.8 4.2L8 11.4 4.3 13.4l.8-4.2L2 6.3l4.2-.5L8 2z"/></svg>`,
	starFilled: `<svg viewBox="0 0 16 16" width="15" height="15" fill="#0078D7" stroke="#0078D7" stroke-width="1.2"><path d="M8 2l1.8 3.8 4.2.5-3.1 2.9.8 4.2L8 11.4 4.3 13.4l.8-4.2L2 6.3l4.2-.5L8 2z"/></svg>`,
	hub: `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.2"><path d="M5.2 2.4l1.1 2.4 2.6.3-1.9 1.8.5 2.6-2.3-1.2-2.3 1.2.5-2.6-1.9-1.8 2.6-.3 1.1-2.4z"/><path d="M9.5 6h4.5M9.5 9h4.5M4 12.5h10"/></svg>`,
	pen: `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.2"><path d="M11.8 2.2l2 2-7.8 7.8-2.6.6.6-2.6 7.8-7.8z"/></svg>`,
	share: `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.2"><path d="M13 8.5v4.5H3V4h4.5M9 2.5h4.5V7M13.5 2.5L7.5 8.5"/></svg>`,
	more: `<svg viewBox="0 0 16 16" width="15" height="15" fill="currentColor"><circle cx="3" cy="8" r="1.2"/><circle cx="8" cy="8" r="1.2"/><circle cx="13" cy="8" r="1.2"/></svg>`,
	books: `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.2"><rect x="3.5" y="2.2" width="9" height="11.6"/><path d="M6 5h4M6 7.5h4"/></svg>`,
	history: `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.2"><path d="M3.2 8A4.8 4.8 0 1 0 4.6 4.6M2.8 2.5v2.4h2.4M8 5.2V8l2 1.4"/></svg>`,
	downloads: `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.2"><path d="M8 2.5v8m0 0l-3-3m3 3l3-3M3 13.5h10"/></svg>`,
	pin: `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.2"><path d="M5.5 2.5h5v3l1.5 2v1.5H8.6V13.5L8 14l-.6-.5V9H4V7.5l1.5-2v-3z"/></svg>`,
	pdf: `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.2"><path d="M3 2h7l3 3v9H3V2z"/><text x="4.5" y="11" font-size="5" fill="currentColor" stroke="none" font-family="Segoe UI,sans-serif">PDF</text></svg>`,
	close: `<svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.2"><path d="M2 2l8 8M10 2l-8 8"/></svg>`,
	minimize: `<svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.2"><path d="M1 6h10"/></svg>`,
	maximize: `<svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.2"><rect x="1.5" y="1.5" width="9" height="9"/></svg>`,
	search: `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5L14 14"/></svg>`,
	mute: `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.2"><path d="M2.5 6h2.5l3.5-3v10L5 10H2.5V6zM11 6l3 4M14 6l-3 4"/></svg>`,
};

// ============================================================================
// Helpers
// ============================================================================

const START_URL = 'about:start';

function buildSearchUrl(query: string, engine: EdgeSearchEngine): string {
	const q = encodeURIComponent(query);
	switch (engine) {
		case 'DuckDuckGo':
			return `https://duckduckgo.com/?q=${q}`;
		case 'Google':
			return `https://www.google.com/search?q=${q}`;
		case 'Wikipedia':
			return `https://en.wikipedia.org/wiki/Special:Search?search=${q}`;
		default:
			return `https://www.bing.com/search?q=${q}&FORM=Z9FD1`;
	}
}

function resolveUserInput(raw: string, engine: EdgeSearchEngine): string {
	const trimmed = raw.trim();
	if (!trimmed) return START_URL;
	if (/^(about:start|edge:\/\/newtab|about:tabs)$/i.test(trimmed)) return START_URL;
	if (/^edge:\/\/pdf\//i.test(trimmed)) return trimmed;
	if (/^https?:\/\//i.test(trimmed)) return trimmed;
	if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/.*)?$/i.test(trimmed) && !trimmed.includes(' ')) {
		return `https://${trimmed}`;
	}
	return buildSearchUrl(trimmed, engine);
}

function isPdfUrl(url: string): boolean {
	return /^edge:\/\/pdf\//i.test(url) || /\.pdf(\?.*|#.*)?$/i.test(url);
}

function fileNameFromUrl(url: string): string {
	try {
		const clean = url.split('?')[0].split('#')[0];
		const part = clean.slice(clean.lastIndexOf('/') + 1);
		return decodeURIComponent(part || 'document.pdf');
	} catch {
		return 'document.pdf';
	}
}

function formatHost(url: string): string {
	if (url === START_URL) return 'Start page';
	if (url.startsWith('edge://')) return url;
	try {
		return new URL(url).hostname;
	} catch {
		return url;
	}
}

function isToday(ts: number): boolean {
	const d = new Date(ts);
	const now = new Date();
	return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
}

function makeButton(className: string, html: string, title: string, onClick: () => void): HTMLButtonElement {
	const btn = document.createElement('button');
	btn.type = 'button';
	btn.className = className;
	btn.innerHTML = html;
	btn.title = title;
	btn.setAttribute('aria-label', title);
	btn.addEventListener('click', (e) => {
		e.stopPropagation();
		onClick();
	});
	return btn;
}

// ============================================================================
// Live Tab Model
// ============================================================================

interface EdgeTab {
	id: number;
	title: string;
	url: string;
	pinned: boolean;
	muted: boolean;
	loading: boolean;
	readingView: boolean;
	isPdf: boolean;
	history: string[];
	historyIndex: number;
	panel: HTMLElement;
	iframe: HTMLIFrameElement | null;
	stompFrame: StompFrame | null;
	stompController: StompControllerInstance | null;
	blobUrl: string | null;
	pdfZoom: number;
	pdfPage: number;
	pdfPages: number;
	pdfRotate: number;
	pdfSpread: boolean;
	pdfFitMode: 'width' | 'page';
	lastSourceHtml: string;
}

export interface LegacyEdgeOptions {
	initialUrl?: string;
	inPrivate?: boolean;
}

export const EDGE_ICON_DATA_URL =
	'data:image/svg+xml;utf8,' +
	encodeURIComponent(
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="4" fill="#0078D7"/><path d="M26.5 17.5c.2-.8.3-1.6.3-2.5 0-6.2-5-11-11.4-11-5.8 0-10.5 4.1-11.2 9.6 1.9-2.3 5.1-3.8 8.7-3.8 4.1 0 6.8 1.9 6.8 4.4 0 1-.4 1.7-1.1 2.2h-7.3c.5 2.9 3.1 4.9 6.7 4.9 2.6 0 4.9-.8 6.7-2.1l-1.1 4.3c-2 1.2-4.6 1.9-7.5 1.9-6.7 0-11.6-4.5-11.6-10.8 0-6.5 5.2-11.5 11.8-11.5 6.8 0 11.4 4.6 11.4 11.2 0 1.1-.1 2.1-.4 3.2h-.8z" fill="#FFFFFF"/></svg>`
	);

const COMPACT_STYLE_ID = 'vibe-edge-compact-styles';

function ensureCompactStyles(): void {
	if (typeof document === 'undefined' || document.getElementById(COMPACT_STYLE_ID)) return;
	const style = document.createElement('style');
	style.id = COMPACT_STYLE_ID;
	style.textContent = `
.vibe-edge {
	min-width: 0;
	min-height: 0;
	box-sizing: border-box;
}
.vibe-edge-hub,
.vibe-edge-aside-drawer,
.vibe-edge-menu,
.vibe-edge-fav-popover {
	max-width: 100%;
	box-sizing: border-box;
}
.vibe-edge.is-compact .vibe-edge-tabbar-btn {
	width: 28px;
}
.vibe-edge.is-compact .vibe-edge-win-btn {
	width: 34px;
}
.vibe-edge.is-compact .vibe-edge-tabbar-spacer {
	min-width: 4px;
}
.vibe-edge.is-compact .vibe-edge-tabs {
	flex: 1 1 auto;
	max-width: none;
	min-width: 0;
}
.vibe-edge.is-compact .vibe-edge-tab {
	min-width: 68px;
	max-width: 170px;
	width: auto;
	flex: 0 1 150px;
	padding: 0 4px 0 6px;
	gap: 4px;
}
.vibe-edge.is-compact .vibe-edge-tab-close,
.vibe-edge.is-compact .vibe-edge-tab-mute {
	width: 16px;
	height: 16px;
}
.vibe-edge.is-compact .vibe-edge-inprivate-pill {
	padding: 0 6px;
	margin: 5px 2px;
	font-size: 10px;
}
.vibe-edge.is-compact .vibe-edge-toolbar {
	height: 36px;
	min-height: 36px;
	padding: 0 2px;
	gap: 1px;
}
.vibe-edge.is-compact .vibe-edge-nav-btn {
	width: 28px;
	height: 30px;
}
.vibe-edge.is-compact .vibe-edge-omnibox-wrap {
	min-width: 60px;
	margin: 0 3px;
}
.vibe-edge.is-compact .vibe-edge-omnibox {
	height: 28px;
}
.vibe-edge.is-compact .vibe-edge-lock-btn,
.vibe-edge.is-compact .vibe-edge-omnibox-btn {
	width: 26px;
	height: 26px;
}
.vibe-edge.is-compact .vibe-edge-address {
	padding: 0 6px;
	font-size: 12px;
}
.vibe-edge.is-compact .vibe-edge-menu {
	top: 68px;
	max-width: calc(100% - 8px);
}
.vibe-edge.is-compact .vibe-edge-fav-popover {
	top: 38px;
	right: 8px;
	max-width: calc(100% - 16px);
}
.vibe-edge.is-compact .vibe-edge-settings-rail {
	width: 132px;
}
.vibe-edge.is-compact .vibe-edge-settings-main {
	padding: 14px 16px;
}
.vibe-edge.is-compact .vibe-edge-subbar {
	padding: 0 6px;
	gap: 4px;
	overflow-x: auto;
}
.vibe-edge.is-compact .vibe-edge-find-input {
	flex: 1 1 100px;
	min-width: 60px;
	max-width: 220px;
}
.vibe-edge.is-compact .vibe-edge-pdf-toolbar {
	padding: 0 6px;
	gap: 4px;
	overflow-x: auto;
}
.vibe-edge.is-compact .vibe-edge-pdf-viewport {
	padding: 12px;
}
.vibe-edge.is-compact .vibe-edge-pdf-sheet {
	max-width: 100%;
	min-height: 0;
	padding: 24px 28px;
}
.vibe-edge.is-compact .vibe-edge-start {
	padding: 16px 14px;
}
.vibe-edge.is-compact .vibe-edge-start-title {
	font-size: 22px;
}
.vibe-edge.is-compact .vibe-edge-tiles {
	grid-template-columns: repeat(auto-fill, minmax(118px, 1fr));
	gap: 8px;
}
.vibe-edge.is-compact .vibe-edge-body.devtools-right .vibe-edge-devtools {
	min-width: 0;
	max-width: 55%;
}
.vibe-edge.is-compact .vibe-edge-devtools-header {
	overflow-x: auto;
}
.vibe-edge.is-ultra-compact .vibe-edge-tabbar-btn {
	width: 24px;
}
.vibe-edge.is-ultra-compact .vibe-edge-win-btn {
	width: 28px;
}
.vibe-edge.is-ultra-compact .vibe-edge-tabbar-spacer {
	min-width: 0;
}
.vibe-edge.is-ultra-compact .vibe-edge-tab {
	min-width: 44px;
	flex: 1 1 80px;
}
.vibe-edge.is-ultra-compact .vibe-edge-nav-btn {
	width: 24px;
}
.vibe-edge.is-ultra-compact .vibe-edge-lock-btn,
.vibe-edge.is-ultra-compact .vibe-edge-omnibox-btn {
	width: 22px;
}
.vibe-edge.is-ultra-compact .vibe-edge-settings-rail {
	width: 108px;
}
.vibe-edge.is-short .vibe-edge-devtools {
	height: 180px;
	max-height: 45%;
}
`;
	document.head.appendChild(style);
}

export function openLegacyEdge(api: DesktopAPI, options: LegacyEdgeOptions = {}): DesktopWindow {
	ensureCompactStyles();
	const inPrivate = Boolean(options.inPrivate);
	const engine = new VibeEdgeEngineBridge(inPrivate);
	let closed = false;
	let nextTabId = 1;
	let nextConsoleId = 1;
	let nextNetId = 1;

	const viewportW = typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1040;
	const viewportH = typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 680;
	const maxInitW = Math.max(240, viewportW - 16);
	const maxInitH = Math.max(180, viewportH - 40);
	const initW = Math.min(1040, maxInitW);
	const initH = Math.min(680, maxInitH);
	const minW = Math.min(460, maxInitW);
	const minH = Math.min(320, maxInitH);

	const tabs: EdgeTab[] = [];
	let activeTab: EdgeTab | null = null;
	let previewsOpen = false;
	let asideDrawerOpen = false;
	let hubOpen = false;
	let hubPinned = false;
	let hubSection: EdgeHubSection = 'favorites';
	let settingsOpen = false;
	let settingsSection: EdgeSettingsSection = 'general';
	let moreMenuOpen = false;
	let favPopoverOpen = false;
	let findBarOpen = false;
	let webNotesActive = false;
	let selectedDomNode: Element | null = null;
	let perfRecording = false;
	let perfSamples: Array<{ time: number; heapMb: number; tabs: number; requests: number }> = [];

	const consoleEntries: EdgeConsoleEntry[] = [
		{
			id: nextConsoleId++,
			level: 'info',
			text: 'Microsoft EdgeHTML 18 F12 Developer Tools ready (vibe-edge.wasm + JS runtime).',
			timestamp: Date.now(),
		},
	];
	const networkRecords: EdgeNetworkRecord[] = [];
	const breakpoints = new Set<number>();

	return api.openWindow({
		title: inPrivate ? 'Microsoft Edge (InPrivate)' : 'Microsoft Edge',
		appId: 'msedge',
		icon: EDGE_ICON_DATA_URL,
		width: initW,
		height: initH,
		minWidth: minW,
		minHeight: minH,
		position: 'center',
		frameless: true,
		render: (win) => {
			const root = document.createElement('div');
			root.className = 'vibe-edge';
			if (inPrivate) root.classList.add('is-dark', 'is-inprivate');
			win.content.replaceChildren(root);

			const updateResponsiveClasses = (): void => {
				const styledW = parseFloat(win.element.style.width);
				const styledH = parseFloat(win.element.style.height);
				const w = root.clientWidth || win.content.clientWidth || (Number.isFinite(styledW) && styledW > 0 ? styledW : initW);
				const h = root.clientHeight || win.content.clientHeight || (Number.isFinite(styledH) && styledH > 0 ? styledH : initH);
				root.classList.toggle('is-compact', w <= 660);
				root.classList.toggle('is-ultra-compact', w <= 460);
				root.classList.toggle('is-short', h <= 480);
			};
			updateResponsiveClasses();
			let resizeObserver: ResizeObserver | null = null;
			if (typeof ResizeObserver === 'function') {
				resizeObserver = new ResizeObserver(() => updateResponsiveClasses());
				resizeObserver.observe(root);
			}

			// ---- 1. Tab Bar ----
			const tabBar = document.createElement('div');
			tabBar.className = 'vibe-edge-tabbar';

			const asideControls = document.createElement('div');
			asideControls.className = 'vibe-edge-aside-controls';
			asideControls.dataset.noWindowDrag = 'true';

			const showAsideBtn = makeButton('vibe-edge-tabbar-btn', ICON_SVG.showAside, 'Tabs you have set aside', () => {
				asideDrawerOpen = !asideDrawerOpen;
				closeTransientPopups('aside');
				renderAsideDrawer();
			});
			const asideBadge = document.createElement('span');
			asideBadge.className = 'vibe-edge-aside-badge';
			asideBadge.hidden = true;
			showAsideBtn.append(asideBadge);

			const setAsideBtn = makeButton('vibe-edge-tabbar-btn', ICON_SVG.setAside, 'Set these tabs aside', () => {
				setCurrentTabsAside();
			});
			asideControls.append(showAsideBtn, setAsideBtn);

			if (inPrivate) {
				const pill = document.createElement('div');
				pill.className = 'vibe-edge-inprivate-pill';
				pill.textContent = 'InPrivate';
				asideControls.append(pill);
			}

			const tabsContainer = document.createElement('div');
			tabsContainer.className = 'vibe-edge-tabs';
			tabsContainer.setAttribute('role', 'tablist');
			tabsContainer.dataset.noWindowDrag = 'true';

			const newTabBtn = makeButton('vibe-edge-tabbar-btn', ICON_SVG.plus, 'New tab (Ctrl+T)', () => {
				createTab(START_URL, true);
			});
			newTabBtn.dataset.noWindowDrag = 'true';

			const previewToggleBtn = makeButton('vibe-edge-tabbar-btn', ICON_SVG.chevronDown, 'Show tab previews', () => {
				previewsOpen = !previewsOpen;
				previewToggleBtn.classList.toggle('is-active', previewsOpen);
				renderTabPreviews();
			});
			previewToggleBtn.dataset.noWindowDrag = 'true';

			const tabSpacer = document.createElement('div');
			tabSpacer.className = 'vibe-edge-tabbar-spacer';

			const winControls = document.createElement('div');
			winControls.className = 'vibe-edge-window-controls';
			winControls.dataset.noWindowDrag = 'true';
			const minBtn = makeButton('vibe-edge-win-btn', ICON_SVG.minimize, 'Minimize', () => win.minimize());
			const maxBtn = makeButton('vibe-edge-win-btn', ICON_SVG.maximize, 'Maximize', () => win.toggleMaximize());
			const closeWinBtn = makeButton('vibe-edge-win-btn is-close', ICON_SVG.close, 'Close', () => win.close());
			winControls.append(minBtn, maxBtn, closeWinBtn);

			tabBar.append(asideControls, tabsContainer, newTabBtn, previewToggleBtn, tabSpacer, winControls);
			const stopTitlebarDrag = win.bindTitlebar(tabBar);

			// ---- 2. Tab Previews Strip (tab-previews.png) ----
			const previewsStrip = document.createElement('div');
			previewsStrip.className = 'vibe-edge-previews';
			previewsStrip.hidden = true;

			// ---- 3. Main Navigation Toolbar ----
			const toolbar = document.createElement('div');
			toolbar.className = 'vibe-edge-toolbar';

			const backBtn = makeButton('vibe-edge-nav-btn', ICON_SVG.back, 'Back', () => goBack());
			const fwdBtn = makeButton('vibe-edge-nav-btn', ICON_SVG.forward, 'Forward', () => goForward());
			const reloadBtn = makeButton('vibe-edge-nav-btn', ICON_SVG.reload, 'Refresh (Ctrl+R)', () => reloadOrStop());
			const homeBtn = makeButton('vibe-edge-nav-btn', ICON_SVG.home, 'Home', () => {
				if (activeTab) void navigateTab(activeTab, START_URL);
			});

			const omniboxWrap = document.createElement('div');
			omniboxWrap.className = 'vibe-edge-omnibox-wrap';
			const omnibox = document.createElement('form');
			omnibox.className = 'vibe-edge-omnibox';

			const lockBtn = makeButton('vibe-edge-lock-btn', ICON_SVG.lock, 'View site information', () => {
				addConsole('info', `Security state for ${activeTab?.url ?? START_URL}: ${activeTab?.url.startsWith('https://') ? 'HTTPS (TLS via Stomp/Wisp)' : 'Internal / HTTP'}`);
			});
			const addressInput = document.createElement('input');
			addressInput.type = 'text';
			addressInput.className = 'vibe-edge-address';
			addressInput.placeholder = 'Search or enter web address';
			addressInput.autocomplete = 'off';
			addressInput.spellcheck = false;
			addressInput.setAttribute('aria-label', 'Search or enter web address');

			const readingBtn = makeButton('vibe-edge-omnibox-btn', ICON_SVG.readingView, 'Reading view', () => {
				if (activeTab) void toggleReadingView(activeTab);
			});
			const favStarBtn = makeButton('vibe-edge-omnibox-btn', ICON_SVG.star, 'Add to favorites or reading list', () => {
				favPopoverOpen = !favPopoverOpen;
				closeTransientPopups('fav');
				renderFavPopover();
			});

			omnibox.append(lockBtn, addressInput, readingBtn, favStarBtn);

			const autocompleteEl = document.createElement('div');
			autocompleteEl.className = 'vibe-edge-autocomplete';
			autocompleteEl.hidden = true;
			omniboxWrap.append(omnibox, autocompleteEl);

			const hubBtn = makeButton('vibe-edge-nav-btn', ICON_SVG.hub, 'Hub (Favorites, Reading list, Books, History, Downloads)', () => {
				hubOpen = !hubOpen;
				closeTransientPopups('hub');
				renderHub();
			});
			const webNotesBtn = makeButton('vibe-edge-nav-btn', ICON_SVG.pen, 'Add notes (Web Notes)', () => {
				webNotesActive = !webNotesActive;
				webNotesBtn.classList.toggle('is-active', webNotesActive);
				webNotesBar.hidden = !webNotesActive;
				inkCanvas.hidden = !webNotesActive;
				if (webNotesActive) resizeInkCanvas();
			});
			const shareBtn = makeButton('vibe-edge-nav-btn', ICON_SVG.share, 'Share link', () => {
				const url = activeTab?.url ?? START_URL;
				if (navigator.clipboard?.writeText) {
					void navigator.clipboard.writeText(url).catch(() => {});
				}
				addConsole('info', `Shared URL copied: ${url}`);
			});
			const moreBtn = makeButton('vibe-edge-nav-btn', ICON_SVG.more, 'Settings and more', () => {
				moreMenuOpen = !moreMenuOpen;
				closeTransientPopups('more');
				renderMoreMenu();
			});

			toolbar.append(backBtn, fwdBtn, reloadBtn, homeBtn, omniboxWrap, hubBtn, webNotesBtn, shareBtn, moreBtn);

			// ---- 4. Favorites Bar ----
			const favBar = document.createElement('div');
			favBar.className = 'vibe-edge-favbar';
			favBar.hidden = true;

			// ---- 5. Find Bar & Web Notes Bar ----
			const findBar = document.createElement('div');
			findBar.className = 'vibe-edge-subbar';
			findBar.hidden = true;
			const findInput = document.createElement('input');
			findInput.type = 'text';
			findInput.className = 'vibe-edge-find-input';
			findInput.placeholder = 'Find on page...';
			const findCount = document.createElement('span');
			findCount.style.fontSize = '12px';
			findCount.style.opacity = '0.75';
			const findPrevBtn = makeButton('vibe-edge-subbar-btn', 'Prev', 'Find previous', () => runFindOnPage(findInput.value, true, true));
			const findNextBtn = makeButton('vibe-edge-subbar-btn', 'Next', 'Find next', () => runFindOnPage(findInput.value, false, true));
			const findCloseBtn = makeButton('vibe-edge-subbar-btn', 'Close', 'Close find bar', () => {
				findBarOpen = false;
				findBar.hidden = true;
				clearFindHighlights();
				engine.dispatch('close_find');
			});
			findInput.addEventListener('input', () => runFindOnPage(findInput.value));
			findInput.addEventListener('keydown', (e) => {
				if (e.key === 'Enter') {
					e.preventDefault();
					runFindOnPage(findInput.value, e.shiftKey, true);
				}
				if (e.key === 'Escape') {
					findBarOpen = false;
					findBar.hidden = true;
					clearFindHighlights();
					engine.dispatch('close_find');
				}
			});
			findBar.append(findInput, findCount, findPrevBtn, findNextBtn, findCloseBtn);

			const webNotesBar = document.createElement('div');
			webNotesBar.className = 'vibe-edge-subbar is-webnotes';
			webNotesBar.hidden = true;
			const notesLabel = document.createElement('strong');
			notesLabel.textContent = 'Web Notes';
			notesLabel.style.marginRight = '8px';
			let inkColor = '#0078D7';
			let inkWidth = 3;
			const penBlue = makeButton('vibe-edge-subbar-btn', 'Blue Pen', 'Blue Pen', () => { inkColor = '#0078D7'; inkWidth = 3; });
			const penYellow = makeButton('vibe-edge-subbar-btn', 'Highlighter', 'Yellow Highlighter', () => { inkColor = 'rgba(255,235,59,0.55)'; inkWidth = 14; });
			const clearInkBtn = makeButton('vibe-edge-subbar-btn', 'Clear Ink', 'Clear Ink', () => {
				const ctx = inkCanvas.getContext('2d');
				ctx?.clearRect(0, 0, inkCanvas.width, inkCanvas.height);
			});
			const exitNotesBtn = makeButton('vibe-edge-subbar-btn', 'Exit', 'Exit Web Notes', () => {
				webNotesActive = false;
				webNotesBtn.classList.remove('is-active');
				webNotesBar.hidden = true;
				inkCanvas.hidden = true;
			});
			webNotesBar.append(notesLabel, penBlue, penYellow, clearInkBtn, exitNotesBtn);

			// ---- 6. Workspace Body (Stage + Flyouts + F12 DevTools) ----
			const body = document.createElement('div');
			body.className = 'vibe-edge-body';

			const stageRow = document.createElement('div');
			stageRow.className = 'vibe-edge-stage-row';

			const viewport = document.createElement('div');
			viewport.className = 'vibe-edge-viewport';

			const inkCanvas = document.createElement('canvas');
			inkCanvas.className = 'vibe-edge-ink-canvas';
			inkCanvas.hidden = true;
			let drawingInk = false;
			const resizeInkCanvas = (): void => {
				const rect = viewport.getBoundingClientRect();
				inkCanvas.width = Math.max(1, Math.floor(rect.width));
				inkCanvas.height = Math.max(1, Math.floor(rect.height));
			};
			inkCanvas.addEventListener('pointerdown', (e) => {
				drawingInk = true;
				const ctx = inkCanvas.getContext('2d');
				if (!ctx) return;
				const rect = inkCanvas.getBoundingClientRect();
				ctx.beginPath();
				ctx.strokeStyle = inkColor;
				ctx.lineWidth = inkWidth;
				ctx.lineCap = 'round';
				ctx.moveTo(e.clientX - rect.left, e.clientY - rect.top);
			});
			inkCanvas.addEventListener('pointermove', (e) => {
				if (!drawingInk) return;
				const ctx = inkCanvas.getContext('2d');
				if (!ctx) return;
				const rect = inkCanvas.getBoundingClientRect();
				ctx.lineTo(e.clientX - rect.left, e.clientY - rect.top);
				ctx.stroke();
			});
			const stopInk = (): void => { drawingInk = false; };
			inkCanvas.addEventListener('pointerup', stopInk);
			inkCanvas.addEventListener('pointerleave', stopInk);
			viewport.append(inkCanvas);

			// Hub Flyout (hub.png)
			const hubEl = document.createElement('aside');
			hubEl.className = 'vibe-edge-flyout vibe-edge-hub';
			hubEl.hidden = true;

			// Settings Pane (settings-light.png & settings-dark.png)
			const settingsEl = document.createElement('aside');
			settingsEl.className = 'vibe-edge-flyout vibe-edge-settings';
			settingsEl.hidden = true;

			// Tabs Aside Drawer
			const asideDrawerEl = document.createElement('aside');
			asideDrawerEl.className = 'vibe-edge-aside-drawer';
			asideDrawerEl.hidden = true;

			stageRow.append(viewport, hubEl, settingsEl, asideDrawerEl);

			// More (...) Menu
			const moreMenuEl = document.createElement('div');
			moreMenuEl.className = 'vibe-edge-menu';
			moreMenuEl.hidden = true;

			// Add Favorite Popover
			const favPopoverEl = document.createElement('div');
			favPopoverEl.className = 'vibe-edge-fav-popover';
			favPopoverEl.hidden = true;

			// F12 DevTools Drawer
			const devtoolsEl = document.createElement('section');
			devtoolsEl.className = 'vibe-edge-devtools';
			devtoolsEl.hidden = true;

			body.append(stageRow, devtoolsEl);
			root.append(tabBar, previewsStrip, toolbar, favBar, findBar, webNotesBar, body, moreMenuEl, favPopoverEl);

			// ---- Helper Functions ----

			function closeTransientPopups(except?: 'hub' | 'settings' | 'more' | 'fav' | 'aside'): void {
				if (except !== 'more') {
					moreMenuOpen = false;
					moreMenuEl.hidden = true;
				}
				if (except !== 'fav') {
					favPopoverOpen = false;
					favPopoverEl.hidden = true;
				}
				if (except !== 'settings') {
					settingsOpen = false;
					settingsEl.hidden = true;
				}
				if (except !== 'hub' && (!hubPinned || except === 'settings')) {
					hubOpen = false;
					hubEl.hidden = true;
				}
				hubBtn.classList.toggle('is-active', hubOpen);
				if (except !== 'aside') {
					asideDrawerOpen = false;
					asideDrawerEl.hidden = true;
				}
				showAsideBtn.classList.toggle('is-active', asideDrawerOpen);
				autocompleteEl.hidden = true;
			}

			function applyTheme(): void {
				const st = engine.snapshot();
				const dark = st.inPrivate || st.theme === 'Dark';
				root.classList.toggle('is-dark', dark);
				homeBtn.hidden = !st.showHomeButton;
				favBar.hidden = !st.showFavoritesBar;
				renderFavoritesBar();
			}

			function addConsole(level: EdgeConsoleEntry['level'], text: string): void {
				consoleEntries.push({
					id: nextConsoleId++,
					level,
					text,
					timestamp: Date.now(),
				});
				if (consoleEntries.length > 300) consoleEntries.shift();
				if (engine.snapshot().devtoolsOpen && engine.snapshot().devtoolsPanel === 'console') {
					renderDevTools();
				}
			}

			function addNetworkRecord(rec: Omit<EdgeNetworkRecord, 'id' | 'timestamp'>): void {
				networkRecords.push({
					...rec,
					id: nextNetId++,
					timestamp: Date.now(),
				});
				if (networkRecords.length > 200) networkRecords.shift();
				if (engine.snapshot().devtoolsOpen && engine.snapshot().devtoolsPanel === 'network') {
					renderDevTools();
				}
			}

			function syncWindowChrome(): void {
				const st = engine.snapshot();
				st.tabs = tabs.map((t) => ({
					id: t.id,
					title: t.title,
					url: t.url,
					pinned: t.pinned,
					muted: t.muted,
					loading: t.loading,
					readingView: t.readingView,
					isPdf: t.isPdf,
				}));
				st.activeTabId = activeTab?.id ?? 0;

				const titleSuffix = inPrivate ? ' - Microsoft Edge (InPrivate)' : ' - Microsoft Edge';
				win.setTitle((activeTab?.title || 'New tab') + titleSuffix);

				const tab = activeTab;
				backBtn.disabled = !tab || tab.historyIndex <= 0;
				fwdBtn.disabled = !tab || tab.historyIndex >= tab.history.length - 1;
				reloadBtn.innerHTML = tab?.loading ? ICON_SVG.stop : ICON_SVG.reload;
				reloadBtn.title = tab?.loading ? 'Stop' : 'Refresh (Ctrl+R)';

				const displayUrl = !tab || tab.url === START_URL ? '' : tab.url;
				if (document.activeElement !== addressInput) {
					addressInput.value = displayUrl;
				}
				const secure = Boolean(tab && tab.url.startsWith('https://'));
				lockBtn.innerHTML = secure ? ICON_SVG.lock : ICON_SVG.globe;
				lockBtn.classList.toggle('is-secure', secure);
				lockBtn.title = secure ? 'Connection is secure (HTTPS via Stomp)' : 'Site information';

				readingBtn.classList.toggle('is-active', Boolean(tab?.readingView));
				hubBtn.classList.toggle('is-active', hubOpen);
				const isFav = Boolean(tab && st.favorites.some((f) => f.url === tab.url));
				favStarBtn.innerHTML = isFav ? ICON_SVG.starFilled : ICON_SVG.star;

				const asideCount = st.asideGroups.reduce((acc, g) => acc + g.tabs.length, 0);
				asideBadge.hidden = asideCount === 0;
				asideBadge.textContent = String(asideCount);

				renderTabs();
				if (previewsOpen) renderTabPreviews();
			}

			function renderTabs(): void {
				tabsContainer.replaceChildren();
				for (const tab of tabs) {
					const el = document.createElement('div');
					el.className = 'vibe-edge-tab';
					if (tab === activeTab) el.classList.add('is-active');
					if (tab.pinned) el.classList.add('is-pinned');
					el.setAttribute('role', 'tab');
					el.setAttribute('aria-selected', String(tab === activeTab));
					el.title = `${tab.title}\n${tab.url} (Right-click to pin/mute)`;

					const fav = document.createElement('span');
					fav.className = 'vibe-edge-tab-favicon';
					fav.innerHTML = tab.isPdf
						? ICON_SVG.pdf
						: tab.url === START_URL
							? ICON_SVG.edgeLogo
							: tab.url.includes('bing.com')
								? ICON_SVG.search
								: ICON_SVG.globe;

					const title = document.createElement('span');
					title.className = 'vibe-edge-tab-title';
					title.textContent = tab.loading ? 'Loading...' : tab.title;

					el.append(fav, title);

					if (tab.muted) {
						const muteBtn = makeButton('vibe-edge-tab-mute', ICON_SVG.mute, 'Unmute tab', () => {
							tab.muted = false;
							engine.dispatch('mute_tab', { id: tab.id, muted: false });
							syncWindowChrome();
						});
						el.append(muteBtn);
					}

					const closeBtn = makeButton('vibe-edge-tab-close', ICON_SVG.close, 'Close tab', () => {
						closeTab(tab);
					});
					el.append(closeBtn);

					el.addEventListener('click', () => selectTab(tab));
					el.addEventListener('contextmenu', (e) => {
						e.preventDefault();
						tab.pinned = !tab.pinned;
						engine.dispatch('pin_tab', { id: tab.id, pinned: tab.pinned });
						syncWindowChrome();
					});
					tabsContainer.append(el);
				}
			}

			function renderTabPreviews(): void {
				previewsStrip.hidden = !previewsOpen;
				if (!previewsOpen) return;
				previewsStrip.replaceChildren();
				for (const tab of tabs) {
					const card = document.createElement('div');
					card.className = 'vibe-edge-preview-card';
					if (tab === activeTab) card.classList.add('is-active');

					const thumb = document.createElement('div');
					thumb.className = 'vibe-edge-preview-thumb';
					const thumbHost = document.createElement('div');
					thumbHost.className = 'vibe-edge-preview-thumb-url';
					thumbHost.textContent = formatHost(tab.url);
					const thumbHeading = document.createElement('div');
					thumbHeading.className = 'vibe-edge-preview-thumb-heading';
					thumbHeading.textContent = tab.title;
					const thumbMeta = document.createElement('div');
					thumbMeta.textContent = tab.isPdf
						? `PDF Document - Page ${tab.pdfPage}/${tab.pdfPages}`
						: tab.readingView
							? 'Reading View'
							: tab.url === START_URL
								? 'Top sites & web search'
								: 'Live Stomp tab';
					thumb.append(thumbHost, thumbHeading, thumbMeta);

					const footer = document.createElement('div');
					footer.className = 'vibe-edge-preview-footer';
					const icon = document.createElement('span');
					icon.className = 'vibe-edge-tab-favicon';
					icon.innerHTML = tab.isPdf ? ICON_SVG.pdf : tab.url === START_URL ? ICON_SVG.edgeLogo : ICON_SVG.globe;
					const label = document.createElement('span');
					label.className = 'vibe-edge-preview-title';
					label.textContent = tab.pinned ? `Pinned  ${tab.title}` : tab.title;
					const closeBtn = makeButton('vibe-edge-tab-close', ICON_SVG.close, 'Close tab', () => closeTab(tab));
					footer.append(icon, label, closeBtn);

					card.append(thumb, footer);
					card.addEventListener('click', () => selectTab(tab));
					previewsStrip.append(card);
				}
			}

			function renderFavoritesBar(): void {
				favBar.replaceChildren();
				for (const fav of engine.snapshot().favorites) {
					const item = makeButton('vibe-edge-favbar-item', `${ICON_SVG.star} <span></span>`, fav.url, () => {
						if (activeTab) void navigateTab(activeTab, fav.url);
					});
					const span = item.querySelector('span');
					if (span) span.textContent = fav.title;
					favBar.append(item);
				}
			}

			// ---- Tab Lifecycle & Navigation ----

			function createTab(url: string, activate = true): EdgeTab {
				const panel = document.createElement('div');
				panel.className = 'vibe-edge-tab-panel';
				panel.hidden = true;
				viewport.append(panel);

				const tab: EdgeTab = {
					id: nextTabId++,
					title: url === START_URL ? 'Start page' : formatHost(url),
					url,
					pinned: false,
					muted: false,
					loading: false,
					readingView: false,
					isPdf: isPdfUrl(url),
					history: [url],
					historyIndex: 0,
					panel,
					iframe: null,
					stompFrame: null,
					stompController: null,
					blobUrl: null,
					pdfZoom: 100,
					pdfPage: 1,
					pdfPages: 1,
					pdfRotate: 0,
					pdfSpread: false,
					pdfFitMode: 'width',
					lastSourceHtml: '',
				};
				tabs.push(tab);
				engine.dispatch('new_tab', { id: tab.id, url });
				if (activate) selectTab(tab);
				void renderTabContent(tab, url, false);
				syncWindowChrome();
				return tab;
			}

			function selectTab(tab: EdgeTab): void {
				clearFindHighlights();
				activeTab = tab;
				for (const t of tabs) {
					t.panel.hidden = t !== tab;
				}
				engine.dispatch('select_tab', { id: tab.id });
				syncWindowChrome();
				if (findBarOpen && findInput.value.trim()) runFindOnPage(findInput.value);
				if (engine.snapshot().devtoolsOpen) renderDevTools();
			}

			function detachStompFrame(tab: EdgeTab): void {
				if (tab.stompController && tab.stompFrame) {
					const idx = tab.stompController.frames.indexOf(tab.stompFrame);
					if (idx !== -1) tab.stompController.frames.splice(idx, 1);
				}
				tab.stompFrame = null;
				tab.stompController = null;
				if (tab.blobUrl) {
					URL.revokeObjectURL(tab.blobUrl);
					tab.blobUrl = null;
				}
			}

			function closeTab(tab: EdgeTab): void {
				const idx = tabs.indexOf(tab);
				if (idx === -1) return;
				detachStompFrame(tab);
				tab.panel.remove();
				tabs.splice(idx, 1);
				engine.dispatch('close_tab', { id: tab.id });
				if (tabs.length === 0) {
					createTab(START_URL, true);
					return;
				}
				if (activeTab === tab) {
					selectTab(tabs[Math.min(idx, tabs.length - 1)]);
				} else {
					syncWindowChrome();
				}
			}

			function setCurrentTabsAside(): void {
				const movable = tabs.filter((t) => !t.pinned);
				if (movable.length === 0) return;
				engine.dispatch('set_tabs_aside', { count: movable.length });
				for (const t of movable) {
					detachStompFrame(t);
					t.panel.remove();
					const i = tabs.indexOf(t);
					if (i !== -1) tabs.splice(i, 1);
				}
				createTab(START_URL, true);
			}

			async function navigateTab(tab: EdgeTab, rawUrl: string, pushHistory = true): Promise<void> {
				const url = resolveUserInput(rawUrl, engine.snapshot().searchEngine);
				tab.readingView = false;
				tab.isPdf = isPdfUrl(url);
				tab.url = url;
				if (pushHistory) {
					tab.history = tab.history.slice(0, tab.historyIndex + 1);
					if (tab.history[tab.history.length - 1] !== url) {
						tab.history.push(url);
						tab.historyIndex = tab.history.length - 1;
					}
				}
				engine.dispatch('navigate', { id: tab.id, url });
				await renderTabContent(tab, url, true);
			}

			function goBack(): void {
				if (!activeTab || activeTab.historyIndex <= 0) return;
				activeTab.historyIndex--;
				const target = activeTab.history[activeTab.historyIndex];
				void navigateTab(activeTab, target, false);
			}

			function goForward(): void {
				if (!activeTab || activeTab.historyIndex >= activeTab.history.length - 1) return;
				activeTab.historyIndex++;
				const target = activeTab.history[activeTab.historyIndex];
				void navigateTab(activeTab, target, false);
			}

			function reloadOrStop(): void {
				if (!activeTab) return;
				if (activeTab.loading) {
					activeTab.loading = false;
					syncWindowChrome();
					return;
				}
				void renderTabContent(activeTab, activeTab.url, true);
			}

			// ---- Viewport Rendering (Start Page / PDF Reader / Reading View / Stomp Live Frame) ----

			function renderStartPage(tab: EdgeTab): void {
				detachStompFrame(tab);
				tab.iframe = null;
				tab.loading = false;
				tab.title = inPrivate ? 'InPrivate' : 'Start page';
				tab.lastSourceHtml = '<!-- edge://newtab -->';

				const wrap = document.createElement('div');
				wrap.className = 'vibe-edge-start';
				const inner = document.createElement('div');
				inner.className = 'vibe-edge-start-inner';

				const header = document.createElement('div');
				header.className = 'vibe-edge-start-header';
				const logo = document.createElement('div');
				logo.className = 'vibe-edge-start-logo';
				logo.innerHTML = ICON_SVG.edgeLogo;
				const titleWrap = document.createElement('div');
				const h1 = document.createElement('h1');
				h1.className = 'vibe-edge-start-title';
				h1.textContent = inPrivate ? 'You are browsing InPrivate' : 'Microsoft Edge';
				const sub = document.createElement('div');
				sub.className = 'vibe-edge-start-sub';
				sub.textContent = `EdgeHTML 18 | Stomp Transport | ${engine.statusLabel()}`;
				titleWrap.append(h1, sub);
				header.append(logo, titleWrap);

				const searchForm = document.createElement('form');
				searchForm.className = 'vibe-edge-start-search';
				const searchInput = document.createElement('input');
				searchInput.type = 'text';
				searchInput.placeholder = `Search with ${engine.snapshot().searchEngine} or enter web address`;
				const searchSubmit = document.createElement('button');
				searchSubmit.type = 'submit';
				searchSubmit.innerHTML = ICON_SVG.search;
				searchSubmit.title = 'Search';
				searchForm.append(searchInput, searchSubmit);
				searchForm.addEventListener('submit', (e) => {
					e.preventDefault();
					if (searchInput.value.trim()) {
						void navigateTab(tab, searchInput.value);
					}
				});

				const tilesLabel = document.createElement('h2');
				tilesLabel.className = 'vibe-edge-tiles-label';
				tilesLabel.textContent = 'Top sites';

				const tilesGrid = document.createElement('div');
				tilesGrid.className = 'vibe-edge-tiles';
				const topSites = [
					{ badge: 'B', name: 'Microsoft Bing', host: 'bing.com', url: 'https://www.bing.com/?FORM=Z9FD1', color: '#00809d' },
					{ badge: 'W', name: 'Wikipedia', host: 'en.wikipedia.org', url: 'https://en.wikipedia.org/wiki/Microsoft_Edge', color: '#3366cc' },
					{ badge: 'E', name: 'Example Domain', host: 'example.com', url: 'https://example.com/', color: '#0078d7' },
					{ badge: 'D', name: 'DuckDuckGo', host: 'duckduckgo.com', url: 'https://duckduckgo.com/', color: '#de5833' },
					{ badge: 'G', name: 'GitHub', host: 'github.com', url: 'https://github.com/', color: '#24292e' },
					{ badge: 'PDF', name: 'Sample PDF', host: 'dummy.pdf', url: 'edge://pdf/dummy.pdf', color: '#c4314b' },
				];
				for (const site of topSites) {
					const tile = document.createElement('button');
					tile.type = 'button';
					tile.className = 'vibe-edge-tile';
					const badge = document.createElement('div');
					badge.className = 'vibe-edge-tile-badge';
					badge.style.background = site.color;
					badge.textContent = site.badge;
					const name = document.createElement('div');
					name.className = 'vibe-edge-tile-name';
					name.textContent = site.name;
					const host = document.createElement('div');
					host.className = 'vibe-edge-tile-host';
					host.textContent = site.host;
					tile.append(badge, name, host);
					tile.addEventListener('click', () => void navigateTab(tab, site.url));
					tilesGrid.append(tile);
				}

				inner.append(header, searchForm, tilesLabel, tilesGrid);
				wrap.append(inner);
				tab.panel.replaceChildren(wrap);
				syncWindowChrome();
			}

			async function renderPdfView(tab: EdgeTab, url: string): Promise<void> {
				hubOpen = false;
				hubEl.hidden = true;
				hubBtn.classList.remove('is-active');
				closeTransientPopups();
				detachStompFrame(tab);
				tab.iframe = null;
				tab.isPdf = true;
				const fname = fileNameFromUrl(url);
				tab.title = fname;
				tab.loading = true;
				syncWindowChrome();

				const container = document.createElement('div');
				container.className = 'vibe-edge-pdf';

				const pdfToolbar = document.createElement('div');
				pdfToolbar.className = 'vibe-edge-pdf-toolbar';

				const nameEl = document.createElement('div');
				nameEl.className = 'vibe-edge-pdf-name';
				nameEl.innerHTML = `${ICON_SVG.pdf} <span></span>`;
				const nameSpan = nameEl.querySelector('span');
				if (nameSpan) nameSpan.textContent = fname;

				const pageInput = document.createElement('input');
				pageInput.type = 'number';
				pageInput.min = '1';
				pageInput.max = String(tab.pdfPages);
				pageInput.value = String(tab.pdfPage);
				pageInput.className = 'vibe-edge-pdf-page-input';

				const pageTotal = document.createElement('span');
				pageTotal.style.fontSize = '12px';
				pageTotal.textContent = `/ ${tab.pdfPages}`;

				const zoomReadout = document.createElement('span');
				zoomReadout.style.fontSize = '12px';
				zoomReadout.style.minWidth = '42px';
				zoomReadout.style.textAlign = 'center';
				zoomReadout.textContent = `${tab.pdfZoom}%`;

				const pdfViewport = document.createElement('div');
				pdfViewport.className = 'vibe-edge-pdf-viewport';

				const updatePdfTransform = (): void => {
					zoomReadout.textContent = `${tab.pdfZoom}%`;
					const sheets = pdfViewport.querySelectorAll<HTMLElement>('.vibe-edge-pdf-sheet');
					const scale = tab.pdfZoom / 100;
					for (const s of sheets) {
						s.style.transform = `scale(${scale}) rotate(${tab.pdfRotate}deg)`;
					}
					const pagesEl = pdfViewport.querySelector<HTMLElement>('.vibe-edge-pdf-pages');
					pagesEl?.classList.toggle('is-spread', tab.pdfSpread);
				};

				const zoomOutBtn = makeButton('vibe-edge-pdf-btn', '-', 'Zoom out', () => {
					tab.pdfZoom = Math.max(50, tab.pdfZoom - 25);
					updatePdfTransform();
				});
				const zoomInBtn = makeButton('vibe-edge-pdf-btn', '+', 'Zoom in', () => {
					tab.pdfZoom = Math.min(250, tab.pdfZoom + 25);
					updatePdfTransform();
				});
				const fitBtn = makeButton('vibe-edge-pdf-btn', 'Fit width', 'Toggle Fit width / Fit page', () => {
					tab.pdfFitMode = tab.pdfFitMode === 'width' ? 'page' : 'width';
					tab.pdfZoom = tab.pdfFitMode === 'width' ? 100 : 75;
					fitBtn.textContent = tab.pdfFitMode === 'width' ? 'Fit width' : 'Fit page';
					updatePdfTransform();
				});
				const rotateBtn = makeButton('vibe-edge-pdf-btn', 'Rotate', 'Rotate 90 degrees', () => {
					tab.pdfRotate = (tab.pdfRotate + 90) % 360;
					updatePdfTransform();
				});
				const spreadBtn = makeButton('vibe-edge-pdf-btn', 'Two-page', 'Toggle two-page spread', () => {
					tab.pdfSpread = !tab.pdfSpread;
					spreadBtn.classList.toggle('is-active', tab.pdfSpread);
					updatePdfTransform();
				});
				const printBtn = makeButton('vibe-edge-pdf-btn', 'Print', 'Print PDF', () => {
					addConsole('info', `Print requested for ${fname}`);
				});

				pageInput.addEventListener('change', () => {
					const val = Math.max(1, Math.min(tab.pdfPages, Number(pageInput.value) || 1));
					tab.pdfPage = val;
					pageInput.value = String(val);
				});

				pdfToolbar.append(nameEl, pageInput, pageTotal, zoomOutBtn, zoomReadout, zoomInBtn, fitBtn, rotateBtn, spreadBtn, printBtn);
				container.append(pdfToolbar, pdfViewport);
				tab.panel.replaceChildren(container);

				const startMs = performance.now();
				if (url.startsWith('http://') || url.startsWith('https://')) {
					try {
						const res = await stompFetch(url);
						const blob = await res.blob();
						const elapsed = Math.round(performance.now() - startMs);
						addNetworkRecord({
							method: 'GET',
							url,
							status: res.status,
							type: 'application/pdf',
							sizeBytes: blob.size,
							durationMs: elapsed,
							via: 'stomp-fetch',
						});
						if (closed || tab.url !== url) return;
						tab.blobUrl = URL.createObjectURL(blob);
						const embed = document.createElement('iframe');
						embed.className = 'vibe-edge-pdf-embed';
						embed.src = tab.blobUrl;
						pdfViewport.replaceChildren(embed);
						tab.loading = false;
						syncWindowChrome();
						return;
					} catch (err) {
						addConsole('warn', `PDF fetch via Stomp failed for ${url}: ${err instanceof Error ? err.message : String(err)}`);
					}
				}

				// Built-in / fallback authentic Edge PDF sheet (matches pdf-reader.png)
				const pages = document.createElement('div');
				pages.className = 'vibe-edge-pdf-pages';
				const sheet = document.createElement('div');
				sheet.className = 'vibe-edge-pdf-sheet';
				const h = document.createElement('h1');
				h.style.fontSize = '34px';
				h.style.fontWeight = '700';
				h.style.margin = '48px 0 16px 0';
				h.textContent = fname === 'dummy.pdf' ? 'Dummy PDF file' : fname;
				const p = document.createElement('p');
				p.style.fontSize = '15px';
				p.style.lineHeight = '1.6';
				p.textContent = 'Rendered by Microsoft Edge Legacy PDF Reader (EdgeHTML 18 / vibe-edge). Use the toolbar above to zoom, rotate, switch two-page spread, or jump pages.';
				sheet.append(h, p);
				pages.append(sheet);
				pdfViewport.replaceChildren(pages);
				tab.loading = false;
				addNetworkRecord({
					method: 'GET',
					url,
					status: 200,
					type: 'application/pdf',
					sizeBytes: 13264,
					durationMs: Math.round(performance.now() - startMs),
					via: 'builtin',
				});
				syncWindowChrome();
			}

			async function toggleReadingView(tab: EdgeTab): Promise<void> {
				if (tab.url === START_URL || tab.isPdf) return;
				tab.readingView = !tab.readingView;
				if (!tab.readingView) {
					await renderTabContent(tab, tab.url, false);
					return;
				}
				let title = tab.title;
				let bodyText = '';
				try {
					const doc = tab.iframe?.contentDocument;
					if (doc?.body) {
						title = doc.title || title;
						bodyText = doc.body.innerText.trim();
					}
				} catch {
					// Cross-origin frame: fetch via Stomp below.
				}
				if (!bodyText && /^https?:\/\//i.test(tab.url)) {
					try {
						const startMs = performance.now();
						const res = await stompFetch(tab.url);
						const html = await res.text();
						tab.lastSourceHtml = html;
						addNetworkRecord({
							method: 'GET',
							url: tab.url,
							status: res.status,
							type: 'text/html',
							sizeBytes: html.length,
							durationMs: Math.round(performance.now() - startMs),
							via: 'stomp-fetch',
						});
						const parsed = new DOMParser().parseFromString(html, 'text/html');
						title = parsed.title || title;
						bodyText = parsed.body?.textContent?.replace(/\s+/g, ' ').trim() || '';
					} catch {
						bodyText = 'Unable to extract article text for Reading View.';
					}
				}
				const wrap = document.createElement('div');
				wrap.className = 'vibe-edge-reading';
				const article = document.createElement('article');
				article.className = 'vibe-edge-reading-article';
				const h1 = document.createElement('h1');
				h1.textContent = title;
				const meta = document.createElement('div');
				meta.className = 'vibe-edge-reading-meta';
				meta.textContent = `${tab.url} | Reading View`;
				const bodyEl = document.createElement('p');
				bodyEl.textContent = bodyText.slice(0, 12000) || 'No readable text found on this page.';
				article.append(h1, meta, bodyEl);
				wrap.append(article);
				tab.panel.replaceChildren(wrap);
				syncWindowChrome();
			}

			function hookIframeConsole(iframe: HTMLIFrameElement): void {
				try {
					const cw = iframe.contentWindow as (Window & { console?: Console; __edgeHooked?: boolean }) | null;
					if (!cw || !cw.console || cw.__edgeHooked) return;
					cw.__edgeHooked = true;
					for (const level of ['log', 'info', 'warn', 'error'] as const) {
						const orig = cw.console[level].bind(cw.console);
						cw.console[level] = (...args: unknown[]) => {
							orig(...args);
							const msg = args
								.map((a) => (typeof a === 'string' ? a : JSON.stringify(a)))
								.join(' ');
							addConsole(level, msg);
						};
					}
				} catch {
					// Cross-origin frame cannot be hooked.
				}
			}

			async function renderTabContent(tab: EdgeTab, url: string, _forceReload: boolean): Promise<void> {
				if (url === START_URL) {
					renderStartPage(tab);
					return;
				}
				if (isPdfUrl(url)) {
					await renderPdfView(tab, url);
					return;
				}
				tab.loading = true;
				tab.title = formatHost(url);
				syncWindowChrome();

				if (!tab.iframe || !tab.panel.contains(tab.iframe)) {
					detachStompFrame(tab);
					const iframe = document.createElement('iframe');
					iframe.className = 'vibe-edge-iframe';
					iframe.setAttribute('allow', 'fullscreen; clipboard-read; clipboard-write');
					tab.iframe = iframe;
					tab.panel.replaceChildren(iframe);
					iframe.addEventListener('load', () => {
						tab.loading = false;
						hookIframeConsole(iframe);
						try {
							const doc = iframe.contentDocument;
							if (doc?.title) tab.title = doc.title;
							if (doc?.documentElement) {
								tab.lastSourceHtml = doc.documentElement.outerHTML.slice(0, 60000);
							}
						} catch {
							// Cross-origin
						}
						syncWindowChrome();
						if (engine.snapshot().devtoolsOpen && tab === activeTab) {
							renderDevTools();
						}
					});
				}

				const startMs = performance.now();
				try {
					if (!tab.stompFrame) {
						const controller = await getStompController();
						if (closed || !tab.iframe) return;
						tab.stompController = controller;
						tab.stompFrame = controller.createFrame(tab.iframe);
					}
					await tab.stompFrame.go(url);
					addNetworkRecord({
						method: 'GET',
						url,
						status: 200,
						type: 'document',
						sizeBytes: 0,
						durationMs: Math.round(performance.now() - startMs),
						via: 'stomp-frame',
					});
					tab.loading = false;
					syncWindowChrome();
				} catch (err) {
					// Fallback: fetch HTML via stompFetch and render into srcdoc so the page still loads cleanly.
					try {
						const res = await stompFetch(url);
						const html = await res.text();
						tab.lastSourceHtml = html;
						addNetworkRecord({
							method: 'GET',
							url,
							status: res.status,
							type: res.headers.get('content-type') || 'text/html',
							sizeBytes: html.length,
							durationMs: Math.round(performance.now() - startMs),
							via: 'stomp-fetch',
						});
						if (tab.iframe) {
							const baseTag = `<base href="${url.replace(/"/g, '&quot;')}">`;
							tab.iframe.srcdoc = html.includes('<head>') ? html.replace('<head>', `<head>${baseTag}`) : baseTag + html;
						}
						tab.loading = false;
						syncWindowChrome();
					} catch (fallbackErr) {
						tab.loading = false;
						const msg = err instanceof Error ? err.message : String(fallbackErr);
						addConsole('error', `Navigation failed for ${url}: ${msg}`);
						addNetworkRecord({
							method: 'GET',
							url,
							status: 0,
							type: 'error',
							sizeBytes: 0,
							durationMs: Math.round(performance.now() - startMs),
							via: 'stomp-frame',
						});
						if (tab.iframe) {
							tab.iframe.srcdoc = `<!doctype html><html><body style="font-family:'Segoe UI',sans-serif;padding:48px;color:#333">
								<h1 style="font-weight:300;font-size:28px;color:#0078D7">Hmm, we can't reach this page.</h1>
								<p>Try checking the URL or your Stomp/Wisp relay connection.</p>
								<pre style="background:#f2f2f2;padding:12px;font-size:12px">${msg.replace(/</g, '&lt;')}</pre>
							</body></html>`;
						}
						syncWindowChrome();
					}
				}
			}

			// ---- Omnibox & Autocomplete ----

			function renderAutocomplete(query: string): void {
				const q = query.trim().toLowerCase();
				if (!q) {
					autocompleteEl.hidden = true;
					return;
				}
				const st = engine.snapshot();
				const items: Array<{ title: string; url: string }> = [];
				for (const f of st.favorites) {
					if (f.title.toLowerCase().includes(q) || f.url.toLowerCase().includes(q)) {
						items.push({ title: f.title, url: f.url });
					}
				}
				for (const h of st.history) {
					if (items.length >= 6) break;
					if ((h.title.toLowerCase().includes(q) || h.url.toLowerCase().includes(q)) && !items.some((i) => i.url === h.url)) {
						items.push({ title: h.title, url: h.url });
					}
				}
				items.unshift({ title: `Search ${st.searchEngine} for "${query.trim()}"`, url: buildSearchUrl(query.trim(), st.searchEngine) });

				autocompleteEl.replaceChildren();
				for (const item of items.slice(0, 7)) {
					const row = document.createElement('button');
					row.type = 'button';
					row.className = 'vibe-edge-suggestion';
					const t = document.createElement('span');
					t.className = 'vibe-edge-suggestion-title';
					t.textContent = item.title;
					const u = document.createElement('span');
					u.className = 'vibe-edge-suggestion-url';
					u.textContent = item.url;
					row.append(t, u);
					row.addEventListener('mousedown', (e) => {
						e.preventDefault();
						autocompleteEl.hidden = true;
						if (activeTab) void navigateTab(activeTab, item.url);
					});
					autocompleteEl.append(row);
				}
				autocompleteEl.hidden = false;
			}

			omnibox.addEventListener('submit', (e) => {
				e.preventDefault();
				autocompleteEl.hidden = true;
				if (activeTab) void navigateTab(activeTab, addressInput.value);
				addressInput.blur();
			});
			addressInput.addEventListener('input', () => renderAutocomplete(addressInput.value));
			addressInput.addEventListener('focus', () => addressInput.select());
			addressInput.addEventListener('blur', () => {
				setTimeout(() => { autocompleteEl.hidden = true; }, 120);
			});

			// ---- Hub Flyout (hub.png) ----

			function renderHub(): void {
				hubEl.hidden = !hubOpen;
				hubEl.classList.toggle('is-pinned', hubPinned);
				hubBtn.classList.toggle('is-active', hubOpen);
				if (!hubOpen) return;

				hubEl.replaceChildren();
				const nav = document.createElement('div');
				nav.className = 'vibe-edge-hub-nav';
				const sections: Array<{ id: EdgeHubSection; label: string; icon: string }> = [
					{ id: 'favorites', label: 'Favorites', icon: ICON_SVG.star },
					{ id: 'reading', label: 'Reading list', icon: ICON_SVG.readingView },
					{ id: 'books', label: 'Books', icon: ICON_SVG.books },
					{ id: 'history', label: 'History', icon: ICON_SVG.history },
					{ id: 'downloads', label: 'Downloads', icon: ICON_SVG.downloads },
				];
				for (const s of sections) {
					const b = makeButton('vibe-edge-hub-tab', s.icon, s.label, () => {
						hubSection = s.id;
						renderHub();
					});
					b.classList.toggle('is-active', hubSection === s.id);
					nav.append(b);
				}
				const closeHubBtn = makeButton('vibe-edge-hub-tab', ICON_SVG.chevronRight, 'Close Hub', () => {
					hubOpen = false;
					hubPinned = false;
					renderHub();
				});
				nav.append(closeHubBtn);

				const header = document.createElement('div');
				header.className = 'vibe-edge-hub-header';
				const title = document.createElement('h2');
				title.className = 'vibe-edge-hub-title';
				title.textContent = sections.find((s) => s.id === hubSection)?.label ?? 'Hub';
				const pinBtn = makeButton('vibe-edge-hub-pin', ICON_SVG.pin, hubPinned ? 'Unpin Hub' : 'Pin Hub', () => {
					hubPinned = !hubPinned;
					renderHub();
				});
				pinBtn.classList.toggle('is-pinned', hubPinned);
				header.append(title, pinBtn);

				const content = document.createElement('div');
				content.className = 'vibe-edge-hub-body';
				const st = engine.snapshot();

				if (hubSection === 'favorites') {
					if (st.favorites.length === 0) {
						content.innerHTML = `<div class="vibe-edge-hub-empty"><strong>No favorites yet</strong><span>Click the star in the address bar to save pages here.</span></div>`;
					} else {
						const list = document.createElement('div');
						list.className = 'vibe-edge-hub-list';
						for (const fav of st.favorites) {
							list.append(makeHubItem(fav.title, fav.url, () => {
								if (activeTab) void navigateTab(activeTab, fav.url);
								if (!hubPinned) { hubOpen = false; renderHub(); }
							}, () => {
								engine.dispatch('remove_favorite', { url: fav.url });
								renderFavoritesBar();
								renderHub();
								syncWindowChrome();
							}));
						}
						content.append(list);
					}
				} else if (hubSection === 'reading') {
					if (st.readingList.length === 0) {
						content.innerHTML = `<div class="vibe-edge-hub-empty"><strong>Nothing in your reading list</strong><span>Save articles from the star flyout to read them later.</span></div>`;
					} else {
						const list = document.createElement('div');
						list.className = 'vibe-edge-hub-list';
						for (const item of st.readingList) {
							list.append(makeHubItem(item.title, item.url, () => {
								if (activeTab) void navigateTab(activeTab, item.url);
							}, () => {
								engine.dispatch('toggle_reading_list', { title: item.title, url: item.url });
								renderHub();
							}));
						}
						content.append(list);
					}
				} else if (hubSection === 'books') {
					content.innerHTML = `<div class="vibe-edge-hub-empty">${ICON_SVG.books}<strong>No books yet</strong><span>Open an EPUB book to add it to your library.</span></div>`;
				} else if (hubSection === 'history') {
					const clearBtn = makeButton('vibe-edge-action-btn is-secondary', 'Clear history', 'Clear browsing history', () => {
						engine.dispatch('clear_browsing_data');
						renderHub();
					});
					clearBtn.style.marginBottom = '10px';
					content.append(clearBtn);
					const today = st.history.filter((h) => isToday(h.visitedAt));
					const earlier = st.history.filter((h) => !isToday(h.visitedAt));
					const appendGroup = (label: string, items: EdgeHistoryItem[]): void => {
						if (items.length === 0) return;
						const g = document.createElement('div');
						g.className = 'vibe-edge-hub-group';
						g.textContent = label;
						content.append(g);
						const list = document.createElement('div');
						list.className = 'vibe-edge-hub-list';
						for (const h of items) {
							list.append(makeHubItem(h.title, h.url, () => {
								if (activeTab) void navigateTab(activeTab, h.url);
							}));
						}
						content.append(list);
					};
					appendGroup('Today', today);
					appendGroup('Earlier', earlier);
					if (st.history.length === 0) {
						const empty = document.createElement('div');
						empty.className = 'vibe-edge-hub-empty';
						empty.innerHTML = '<strong>No history yet</strong><span>Pages you visit will appear here.</span>';
						content.append(empty);
					}
				} else if (hubSection === 'downloads') {
					if (st.downloads.length === 0) {
						content.innerHTML = `<div class="vibe-edge-hub-empty"><strong>No downloads</strong><span>Files you download will appear here.</span></div>`;
					} else {
						const clearBtn = makeButton('vibe-edge-action-btn is-secondary', 'Clear all', 'Clear download list', () => {
							engine.dispatch('clear_browsing_data');
							renderHub();
						});
						clearBtn.style.marginBottom = '10px';
						content.append(clearBtn);
						const list = document.createElement('div');
						list.className = 'vibe-edge-hub-list';
						for (const dl of st.downloads) {
							list.append(makeHubItem(dl.fileName, `${dl.status} - ${(dl.bytes / 1024).toFixed(1)} KB`, () => {
								if (activeTab) void navigateTab(activeTab, dl.url);
							}));
						}
						content.append(list);
					}
				}

				hubEl.append(nav, header, content);
			}

			function makeHubItem(title: string, subtitle: string, onOpen: () => void, onRemove?: () => void): HTMLElement {
				const row = document.createElement('div');
				row.className = 'vibe-edge-hub-item';
				const info = document.createElement('div');
				info.className = 'vibe-edge-hub-item-info';
				const t = document.createElement('div');
				t.className = 'vibe-edge-hub-item-title';
				t.textContent = title;
				const u = document.createElement('div');
				u.className = 'vibe-edge-hub-item-url';
				u.textContent = subtitle;
				info.append(t, u);
				row.append(info);
				row.addEventListener('click', onOpen);
				if (onRemove) {
					const del = makeButton('vibe-edge-tab-close', ICON_SVG.close, 'Remove', onRemove);
					row.append(del);
				}
				return row;
			}

			// ---- Settings Pane (settings-light.png & settings-dark.png) ----

			function renderSettings(): void {
				settingsEl.hidden = !settingsOpen;
				if (!settingsOpen) return;

				const st = engine.snapshot();
				settingsEl.replaceChildren();

				const rail = document.createElement('nav');
				rail.className = 'vibe-edge-settings-rail';
				const railTitle = document.createElement('h2');
				railTitle.className = 'vibe-edge-settings-rail-title';
				railTitle.textContent = 'Settings';
				rail.append(railTitle);

				const navDefs: Array<{ id: EdgeSettingsSection; label: string }> = [
					{ id: 'general', label: 'General' },
					{ id: 'privacy', label: 'Privacy & security' },
					{ id: 'passwords', label: 'Passwords & autofill' },
					{ id: 'advanced', label: 'Advanced' },
				];
				for (const item of navDefs) {
					const b = makeButton('vibe-edge-settings-nav-btn', item.label, item.label, () => {
						settingsSection = item.id;
						renderSettings();
					});
					b.classList.toggle('is-active', settingsSection === item.id);
					rail.append(b);
				}

				const spacer = document.createElement('div');
				spacer.className = 'vibe-edge-settings-rail-spacer';
				const aboutBtn = makeButton('vibe-edge-settings-nav-btn', 'About Legacy Edge', 'About Legacy Edge', () => {
					settingsSection = 'about';
					renderSettings();
				});
				aboutBtn.classList.toggle('is-active', settingsSection === 'about');
				rail.append(spacer, aboutBtn);

				const main = document.createElement('div');
				main.className = 'vibe-edge-settings-main';
				const closeBtn = makeButton('vibe-edge-settings-close', ICON_SVG.close, 'Close settings', () => {
					settingsOpen = false;
					renderSettings();
				});
				main.append(closeBtn);

				const heading = document.createElement('h2');
				heading.className = 'vibe-edge-settings-heading';
				heading.textContent =
					settingsSection === 'general'
						? 'General'
						: settingsSection === 'privacy'
							? 'Privacy & security'
							: settingsSection === 'passwords'
								? 'Passwords & autofill'
								: settingsSection === 'advanced'
									? 'Advanced'
									: 'About Microsoft Edge';
				main.append(heading);

				const makeSelectField = (
					label: string,
					optionsList: string[],
					value: string,
					onChange: (v: string) => void
				): HTMLElement => {
					const field = document.createElement('div');
					field.className = 'vibe-edge-field';
					const lbl = document.createElement('label');
					lbl.textContent = label;
					const sel = document.createElement('select');
					sel.className = 'vibe-edge-select';
					for (const opt of optionsList) {
						const o = document.createElement('option');
						o.value = opt;
						o.textContent = opt;
						if (opt === value) o.selected = true;
						sel.append(o);
					}
					sel.addEventListener('change', () => onChange(sel.value));
					field.append(lbl, sel);
					return field;
				};

				const makeToggleField = (label: string, on: boolean, onToggle: () => void): HTMLElement => {
					const field = document.createElement('div');
					field.className = 'vibe-edge-field';
					const lbl = document.createElement('label');
					lbl.textContent = label;
					const row = document.createElement('div');
					row.className = 'vibe-edge-toggle-row';
					const sw = document.createElement('div');
					sw.className = 'vibe-edge-switch';
					sw.classList.toggle('is-on', on);
					const stateText = document.createElement('span');
					stateText.textContent = on ? 'On' : 'Off';
					row.append(sw, stateText);
					row.addEventListener('click', onToggle);
					field.append(lbl, row);
					return field;
				};

				if (settingsSection === 'general') {
					const s1 = document.createElement('h3');
					s1.className = 'vibe-edge-settings-section';
					s1.textContent = 'Customize';
					main.append(
						s1,
						makeSelectField('Choose a theme', ['Light', 'Dark'], st.theme, (val) => {
							engine.dispatch('set_theme', { theme: val === 'Dark' ? 'Dark' : 'Light' });
							applyTheme();
							renderSettings();
						}),
						makeToggleField('Show the favorites bar', st.showFavoritesBar, () => {
							engine.dispatch('toggle_favorites_bar', { enabled: !st.showFavoritesBar });
							applyTheme();
							renderSettings();
						})
					);

					const hr = document.createElement('hr');
					hr.className = 'vibe-edge-settings-divider';
					const s2 = document.createElement('h3');
					s2.className = 'vibe-edge-settings-section';
					s2.textContent = 'Startup';
					main.append(
						hr,
						s2,
						makeSelectField(
							'Open Microsoft Edge with',
							['Start page', 'New tab page', 'Previous pages', 'A specific page or pages'],
							st.openWith,
							(v) => { st.openWith = v; }
						),
						makeSelectField(
							'Open new tabs with',
							['Top sites and suggested content', 'Top sites', 'A blank page'],
							st.newTabWith,
							(v) => { st.newTabWith = v; }
						)
					);
				} else if (settingsSection === 'privacy') {
					const s1 = document.createElement('h3');
					s1.className = 'vibe-edge-settings-section';
					s1.textContent = 'Clear browsing data';
					const statusMsg = document.createElement('div');
					statusMsg.style.fontSize = '12px';
					statusMsg.style.marginTop = '8px';
					statusMsg.style.color = 'var(--edge-accent)';
					const clearBtn = makeButton('vibe-edge-action-btn', 'Clear history, downloads & cache', 'Clear browsing data', () => {
						networkRecords.length = 0;
						engine.dispatch('clear_browsing_data');
						statusMsg.textContent = 'All browsing data cleared.';
					});
					main.append(
						s1,
						clearBtn,
						statusMsg,
						document.createElement('hr'),
						makeToggleField('Send Do Not Track requests', st.doNotTrack, () => {
							st.doNotTrack = !st.doNotTrack;
							renderSettings();
						}),
						makeToggleField('Block pop-ups', st.blockPopups, () => {
							st.blockPopups = !st.blockPopups;
							renderSettings();
						})
					);
				} else if (settingsSection === 'passwords') {
					main.append(
						makeToggleField('Save passwords', st.savePasswords, () => {
							st.savePasswords = !st.savePasswords;
							renderSettings();
						}),
						makeToggleField('Save form entries', st.saveForms, () => {
							st.saveForms = !st.saveForms;
							renderSettings();
						})
					);
				} else if (settingsSection === 'advanced') {
					main.append(
						makeSelectField(
							'Search in the address bar with',
							['Bing', 'DuckDuckGo', 'Google', 'Wikipedia'],
							st.searchEngine,
							(v) => {
								engine.dispatch('set_search_engine', { engine: v });
							}
						),
						makeToggleField('Show the Home button', st.showHomeButton, () => {
							engine.dispatch('toggle_home_button');
							applyTheme();
							renderSettings();
						})
					);
				} else {
					const info = document.createElement('div');
					info.style.display = 'flex';
					info.style.flexDirection = 'column';
					info.style.gap = '10px';
					info.style.lineHeight = '1.5';
					info.innerHTML = `
						<div><strong>Microsoft Edge 44.19041.1266.0</strong></div>
						<div>Microsoft EdgeHTML 18.19041</div>
						<div>State engine: <code>${engine.statusLabel()}</code></div>
						<div>Web transport: <code>Stomp (/scripts/stomp/) over Wisp</code></div>
						<div>DevTools runtime: <code>F12 vibe-edge.wasm + Live DOM/Console/Network</code></div>
						<div style="color:var(--edge-fg-muted);font-size:12px">Windows 10 Visual-Parity Legacy Edge for vibeOS (backwards-compatible launchers down to Windows 1.01).</div>
					`;
					main.append(info);
				}

				settingsEl.append(rail, main);
			}

			// ---- Tabs Aside Drawer ----

			function renderAsideDrawer(): void {
				asideDrawerEl.hidden = !asideDrawerOpen;
				showAsideBtn.classList.toggle('is-active', asideDrawerOpen);
				if (!asideDrawerOpen) return;

				asideDrawerEl.replaceChildren();
				const header = document.createElement('div');
				header.className = 'vibe-edge-hub-header';
				const title = document.createElement('h2');
				title.className = 'vibe-edge-hub-title';
				title.textContent = 'Tabs you set aside';
				const closeBtn = makeButton('vibe-edge-tab-close', ICON_SVG.close, 'Close', () => {
					asideDrawerOpen = false;
					renderAsideDrawer();
				});
				header.append(title, closeBtn);

				const bodyEl = document.createElement('div');
				bodyEl.className = 'vibe-edge-hub-body';
				const groups = engine.snapshot().asideGroups;
				if (groups.length === 0) {
					bodyEl.innerHTML = `<div class="vibe-edge-hub-empty"><strong>No tabs set aside</strong><span>Click "Set these tabs aside" to save your open tabs for later.</span></div>`;
				} else {
					for (const g of groups) {
						const row = document.createElement('div');
						row.style.marginBottom = '16px';
						const meta = document.createElement('div');
						meta.style.display = 'flex';
						meta.style.justifyContent = 'space-between';
						meta.style.alignItems = 'center';
						meta.style.marginBottom = '6px';
						const lbl = document.createElement('strong');
						lbl.textContent = `${g.tabs.length} tab${g.tabs.length === 1 ? '' : 's'}`;
						const restoreBtn = makeButton('vibe-edge-action-btn', 'Restore tabs', 'Restore tabs', () => {
							for (const item of g.tabs) {
								engine.dispatch('restore_aside_tab', { url: item.url });
								createTab(item.url, false);
							}
							asideDrawerOpen = false;
							renderAsideDrawer();
							syncWindowChrome();
						});
						meta.append(lbl, restoreBtn);
						row.append(meta);
						for (const item of g.tabs) {
							row.append(makeHubItem(item.title, item.url, () => {
								createTab(item.url, true);
								asideDrawerOpen = false;
								renderAsideDrawer();
							}));
						}
						bodyEl.append(row);
					}
				}
				asideDrawerEl.append(header, bodyEl);
			}

			// ---- Favorites Flyout ----

			function renderFavPopover(): void {
				favPopoverEl.hidden = !favPopoverOpen;
				if (!favPopoverOpen || !activeTab) return;

				favPopoverEl.replaceChildren();
				const h = document.createElement('strong');
				h.textContent = 'Add to favorites';
				const nameInput = document.createElement('input');
				nameInput.type = 'text';
				nameInput.value = activeTab.title;
				const actions = document.createElement('div');
				actions.style.display = 'flex';
				actions.style.gap = '8px';
				const addFav = makeButton('vibe-edge-action-btn', 'Add favorite', 'Add to Favorites', () => {
					const st = engine.snapshot();
					if (!st.favorites.some((f) => f.url === activeTab!.url)) {
						engine.dispatch('add_favorite', { url: activeTab!.url, title: nameInput.value.trim() || activeTab!.title });
					}
					favPopoverOpen = false;
					renderFavPopover();
					renderFavoritesBar();
					syncWindowChrome();
				});
				const addReading = makeButton('vibe-edge-action-btn is-secondary', 'Reading list', 'Add to Reading list', () => {
					const st = engine.snapshot();
					if (!st.readingList.some((f) => f.url === activeTab!.url)) {
						engine.dispatch('toggle_reading_list', { url: activeTab!.url, title: nameInput.value.trim() || activeTab!.title });
					}
					favPopoverOpen = false;
					renderFavPopover();
				});
				actions.append(addFav, addReading);
				favPopoverEl.append(h, nameInput, actions);
			}

			// ---- More (...) Menu ----

			function renderMoreMenu(): void {
				moreMenuEl.hidden = !moreMenuOpen;
				if (!moreMenuOpen) return;

				const st = engine.snapshot();
				moreMenuEl.replaceChildren();

				const addItem = (label: string, shortcut: string, onClick: () => void): void => {
					const btn = document.createElement('button');
					btn.type = 'button';
					btn.className = 'vibe-edge-menu-item';
					const l = document.createElement('span');
					l.textContent = label;
					const s = document.createElement('span');
					s.className = 'vibe-edge-menu-shortcut';
					s.textContent = shortcut;
					btn.append(l, s);
					btn.addEventListener('click', () => {
						moreMenuOpen = false;
						moreMenuEl.hidden = true;
						onClick();
					});
					moreMenuEl.append(btn);
				};
				const addSep = (): void => {
					const sep = document.createElement('div');
					sep.className = 'vibe-edge-menu-sep';
					moreMenuEl.append(sep);
				};

				addItem('New window', 'Ctrl+N', () => openLegacyEdge(api));
				addItem('New InPrivate window', 'Ctrl+Shift+P', () => openLegacyEdge(api, { inPrivate: true }));
				addSep();

				const zoomRow = document.createElement('div');
				zoomRow.className = 'vibe-edge-menu-zoom';
				const zLbl = document.createElement('span');
				zLbl.className = 'vibe-edge-menu-zoom-label';
				zLbl.textContent = 'Zoom';
				const zVal = document.createElement('span');
				zVal.style.minWidth = '40px';
				zVal.style.textAlign = 'center';
				zVal.textContent = `${st.zoomPct}%`;
				const applyZoom = (pct: number): void => {
					st.zoomPct = Math.max(50, Math.min(200, pct));
					zVal.textContent = `${st.zoomPct}%`;
					viewport.style.zoom = `${st.zoomPct}%`;
				};
				const zMinus = makeButton('vibe-edge-menu-zoom-btn', '-', 'Zoom out', () => applyZoom(st.zoomPct - 10));
				const zPlus = makeButton('vibe-edge-menu-zoom-btn', '+', 'Zoom in', () => applyZoom(st.zoomPct + 10));
				zoomRow.append(zLbl, zMinus, zVal, zPlus);
				moreMenuEl.append(zoomRow);
				addSep();

				addItem('Find on page', 'Ctrl+F', () => {
					findBarOpen = true;
					findBar.hidden = false;
					findInput.focus();
				});
				addItem('Print', 'Ctrl+P', () => {
					addConsole('info', `Print preview triggered for ${activeTab?.url ?? START_URL}`);
				});
				addItem('Open sample PDF', '', () => {
					if (activeTab) void navigateTab(activeTab, 'edge://pdf/dummy.pdf');
				});
				addSep();
				addItem('F12 Developer Tools', 'F12', () => toggleDevTools());
				addItem('Settings', '', () => {
					settingsOpen = true;
					closeTransientPopups('settings');
					renderSettings();
				});
			}

			const FIND_MARK_ATTR = 'data-vibe-edge-find';
			let findMatchEls: HTMLElement[] = [];
			let findActiveIdx = -1;

			function clearFindHighlights(): void {
				for (const mark of findMatchEls) {
					const parent = mark.parentNode;
					if (!parent) continue;
					const textNode = mark.ownerDocument.createTextNode(mark.textContent || '');
					parent.replaceChild(textNode, mark);
					parent.normalize();
				}
				findMatchEls = [];
				findActiveIdx = -1;
			}

			function highlightActiveFindMatch(idx: number): void {
				for (let i = 0; i < findMatchEls.length; i++) {
					const el = findMatchEls[i];
					const active = i === idx;
					el.style.background = active ? '#ff9632' : '#ffeb3b';
					el.style.color = '#000000';
					el.style.outline = active ? '1px solid #d83b01' : 'none';
				}
				const target = findMatchEls[idx];
				if (target && typeof target.scrollIntoView === 'function') {
					try {
						target.scrollIntoView({ block: 'center', inline: 'nearest' });
					} catch {
						// Ignore scrollIntoView errors in synthetic DOMs.
					}
				}
				findCount.textContent =
					findMatchEls.length === 0 ? '0 matches' : `${idx + 1} of ${findMatchEls.length}`;
			}

			function getFindSearchRoots(): HTMLElement[] {
				const roots: HTMLElement[] = [];
				try {
					const bodyEl = activeTab?.iframe?.contentDocument?.body;
					if (bodyEl) roots.push(bodyEl);
				} catch {
					// Cross-origin frame cannot be traversed directly.
				}
				if (roots.length === 0 && activeTab?.panel) {
					roots.push(activeTab.panel);
				}
				return roots;
			}

			function runFindOnPage(query: string, backwards = false, stepOnly = false): void {
				const q = query.trim();
				if (stepOnly && findMatchEls.length > 0 && q) {
					const nextIdx =
						(findActiveIdx + (backwards ? -1 : 1) + findMatchEls.length) % findMatchEls.length;
					findActiveIdx = nextIdx;
					highlightActiveFindMatch(nextIdx);
					engine.dispatch('find_step', { backwards });
					return;
				}
				clearFindHighlights();
				if (!q) {
					findCount.textContent = '';
					engine.dispatch('find_query', { query: '', page_text: '' });
					return;
				}
				const qLower = q.toLowerCase();
				const roots = getFindSearchRoots();
				const collectedText: string[] = [];
				for (const rootNode of roots) {
					const doc = rootNode.ownerDocument;
					const textNodes: Text[] = [];
					const walker = doc.createTreeWalker(rootNode, NodeFilter.SHOW_TEXT, {
						acceptNode(node) {
							const parent = node.parentElement;
							if (!parent) return NodeFilter.FILTER_REJECT;
							const tag = parent.tagName;
							if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'TEXTAREA') {
								return NodeFilter.FILTER_REJECT;
							}
							if (parent.hasAttribute(FIND_MARK_ATTR)) return NodeFilter.FILTER_REJECT;
							return node.nodeValue ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
						},
					});
					let currentNode = walker.nextNode();
					while (currentNode) {
						textNodes.push(currentNode as Text);
						currentNode = walker.nextNode();
					}
					for (const textNode of textNodes) {
						const raw = textNode.nodeValue || '';
						collectedText.push(raw);
						const lower = raw.toLowerCase();
						let searchPos = 0;
						let idx = lower.indexOf(qLower, searchPos);
						if (idx === -1) continue;
						const frag = doc.createDocumentFragment();
						while (idx !== -1) {
							if (idx > searchPos) {
								frag.appendChild(doc.createTextNode(raw.slice(searchPos, idx)));
							}
							const mark = doc.createElement('mark');
							mark.setAttribute(FIND_MARK_ATTR, '1');
							mark.style.padding = '0 1px';
							mark.style.borderRadius = '2px';
							mark.textContent = raw.slice(idx, idx + q.length);
							frag.appendChild(mark);
							findMatchEls.push(mark);
							searchPos = idx + q.length;
							idx = lower.indexOf(qLower, searchPos);
						}
						if (searchPos < raw.length) {
							frag.appendChild(doc.createTextNode(raw.slice(searchPos)));
						}
						textNode.parentNode?.replaceChild(frag, textNode);
					}
				}
				engine.dispatch('find_query', {
					query: q,
					page_text: collectedText.join('').slice(0, 8192),
				});
				if (findMatchEls.length === 0) {
					findCount.textContent = '0 matches';
					return;
				}
				findActiveIdx = backwards ? findMatchEls.length - 1 : 0;
				highlightActiveFindMatch(findActiveIdx);
			}

			// ---- F12 DevTools Drawer (vibe-edge.wasm + Live DOM/Console/Network/Sources/Performance) ----

			function toggleDevTools(force?: boolean): void {
				const st = engine.snapshot();
				const targetOpen = force !== undefined ? force : !st.devtoolsOpen;
				if (targetOpen !== st.devtoolsOpen) {
					engine.dispatch('devtools_toggle', { open: targetOpen });
				}
				renderDevTools();
			}

			function evalInDevTools(expr: string): string {
				const code = expr.trim();
				if (!code) return '';
				addConsole('input', `> ${code}`);
				engine.dispatch('devtools_eval', { expression: code });

				try {
					let cw: (Window & { eval?: (s: string) => unknown }) | null = null;
					try {
						cw = activeTab?.iframe?.contentWindow as (Window & { eval?: (s: string) => unknown }) | null;
					} catch {
						cw = null;
					}
					const out = evalDevToolsJs(code, {
						location: activeTab?.url ?? START_URL,
						title: activeTab?.title ?? '',
						tabs: tabs.length,
						contentWindow: cw,
					});
					const formatted = typeof out === 'string' ? out : JSON.stringify(out) ?? String(out);
					addConsole('result', formatted);
					return formatted;
				} catch (err) {
					const msg = err instanceof Error ? err.message : String(err);
					addConsole('error', msg);
					return msg;
				}
			}

			function renderDevTools(): void {
				const st = engine.snapshot();
				devtoolsEl.hidden = !st.devtoolsOpen;
				body.classList.toggle('devtools-right', st.devtoolsOpen && st.devtoolsDock === 'right');
				if (!st.devtoolsOpen) return;

				devtoolsEl.replaceChildren();
				const header = document.createElement('div');
				header.className = 'vibe-edge-devtools-header';

				const panels: Array<{ id: EdgeDevToolsPanel; label: string }> = [
					{ id: 'elements', label: 'Elements' },
					{ id: 'console', label: 'Console' },
					{ id: 'network', label: 'Network' },
					{ id: 'sources', label: 'Sources' },
					{ id: 'performance', label: 'Performance' },
				];
				for (const p of panels) {
					const b = makeButton('vibe-edge-devtools-tab', p.label, p.label, () => {
						engine.dispatch('devtools_select_panel', { panel: p.id });
						renderDevTools();
					});
					b.classList.toggle('is-active', st.devtoolsPanel === p.id);
					header.append(b);
				}

				const badge = document.createElement('span');
				badge.className = 'vibe-edge-devtools-badge';
				badge.textContent = engine.isWasmActive() ? 'vibe-edge.wasm + JS' : 'WASM offline';
				header.append(badge);

				const dockBtn = makeButton(
					'vibe-edge-devtools-ctrl',
					st.devtoolsDock === 'bottom' ? '◧' : '⬓',
					st.devtoolsDock === 'bottom' ? 'Dock to right' : 'Dock to bottom',
					() => {
						st.devtoolsDock = st.devtoolsDock === 'bottom' ? 'right' : 'bottom';
						renderDevTools();
					}
				);
				const closeDtBtn = makeButton('vibe-edge-devtools-ctrl', ICON_SVG.close, 'Close F12 DevTools', () => toggleDevTools(false));
				header.append(dockBtn, closeDtBtn);

				const dtBody = document.createElement('div');
				dtBody.className = 'vibe-edge-devtools-body';

				if (st.devtoolsPanel === 'elements') {
					renderDevToolsElements(dtBody);
				} else if (st.devtoolsPanel === 'console') {
					renderDevToolsConsole(dtBody);
				} else if (st.devtoolsPanel === 'network') {
					renderDevToolsNetwork(dtBody);
				} else if (st.devtoolsPanel === 'sources') {
					renderDevToolsSources(dtBody);
				} else {
					renderDevToolsPerformance(dtBody);
				}

				devtoolsEl.append(header, dtBody);
			}

			function getInspectableRoot(): Element | null {
				try {
					const doc = activeTab?.iframe?.contentDocument;
					if (doc?.documentElement) return doc.documentElement;
				} catch {
					// Cross-origin frame
				}
				return activeTab?.panel.firstElementChild ?? null;
			}

			function renderDevToolsElements(container: HTMLElement): void {
				const split = document.createElement('div');
				split.className = 'vibe-edge-dt-split';
				const treeEl = document.createElement('div');
				treeEl.className = 'vibe-edge-dt-tree';
				const stylesEl = document.createElement('div');
				stylesEl.className = 'vibe-edge-dt-styles';

				const rootNode = getInspectableRoot();
				if (!rootNode) {
					treeEl.textContent = 'No inspectable DOM tree in active tab.';
				} else {
					if (!selectedDomNode || !rootNode.contains(selectedDomNode)) {
						selectedDomNode = rootNode;
					}
					let renderedCount = 0;
					const walk = (el: Element, depth: number): void => {
						if (renderedCount > 120) return;
						renderedCount++;
						const row = document.createElement('div');
						row.className = 'vibe-edge-dt-node';
						if (el === selectedDomNode) row.classList.add('is-selected');
						row.style.paddingLeft = `${depth * 14 + 4}px`;

						const tag = el.tagName.toLowerCase();
						row.append(document.createTextNode('<'));
						const tagSpan = document.createElement('span');
						tagSpan.className = 'vibe-edge-dt-tag';
						tagSpan.textContent = tag;
						row.append(tagSpan);
						for (const attr of Array.from(el.attributes).slice(0, 3)) {
							row.append(document.createTextNode(' '));
							const attrSpan = document.createElement('span');
							attrSpan.className = 'vibe-edge-dt-attr';
							attrSpan.textContent = `${attr.name}="${attr.value.slice(0, 28)}"`;
							row.append(attrSpan);
						}
						row.append(document.createTextNode('>'));
						row.addEventListener('click', () => {
							selectedDomNode = el;
							renderDevTools();
						});
						treeEl.append(row);
						for (const child of Array.from(el.children)) {
							walk(child, depth + 1);
						}
					};
					walk(rootNode, 0);

					if (selectedDomNode) {
						const winObj = selectedDomNode.ownerDocument.defaultView ?? window;
						const cs = winObj.getComputedStyle(selectedDomNode);
						const props = ['display', 'position', 'width', 'height', 'color', 'background-color', 'font-family', 'font-size', 'margin', 'padding'];
						const header = document.createElement('div');
						header.style.fontWeight = '600';
						header.style.marginBottom = '6px';
						header.textContent = `Computed Styles: <${selectedDomNode.tagName.toLowerCase()}>`;
						stylesEl.append(header);
						for (const prop of props) {
							const line = document.createElement('div');
							line.textContent = `${prop}: ${cs.getPropertyValue(prop)};`;
							stylesEl.append(line);
						}
					}
				}
				split.append(treeEl, stylesEl);
				container.append(split);
			}

			function renderDevToolsConsole(container: HTMLElement): void {
				const wrap = document.createElement('div');
				wrap.className = 'vibe-edge-dt-console';
				const log = document.createElement('div');
				log.className = 'vibe-edge-dt-console-log';
				for (const entry of consoleEntries) {
					const row = document.createElement('div');
					row.className = `vibe-edge-dt-entry is-${entry.level}`;
					row.textContent = entry.text;
					log.append(row);
				}
				log.scrollTop = log.scrollHeight;

				const repl = document.createElement('form');
				repl.className = 'vibe-edge-dt-repl';
				const prompt = document.createElement('span');
				prompt.textContent = '>';
				prompt.style.color = 'var(--edge-accent)';
				const input = document.createElement('input');
				input.type = 'text';
				input.placeholder = 'Evaluate JS expression (Enter to run)...';
				const clearBtn = makeButton('vibe-edge-subbar-btn', 'Clear', 'Clear console', () => {
					consoleEntries.length = 0;
					renderDevTools();
				});
				repl.append(prompt, input, clearBtn);
				repl.addEventListener('submit', (e) => {
					e.preventDefault();
					const val = input.value;
					input.value = '';
					evalInDevTools(val);
					renderDevTools();
				});
				wrap.append(log, repl);
				container.append(wrap);
			}

			function renderDevToolsNetwork(container: HTMLElement): void {
				const scroll = document.createElement('div');
				scroll.className = 'vibe-edge-dt-scroll';
				const table = document.createElement('table');
				table.className = 'vibe-edge-dt-table';
				table.innerHTML = `<thead><tr><th>Method</th><th>URL</th><th>Status</th><th>Via</th><th>Type</th><th>Time</th><th>Waterfall</th></tr></thead>`;
				const tbody = document.createElement('tbody');
				const maxDur = Math.max(100, ...networkRecords.map((r) => r.durationMs));
				for (const r of networkRecords) {
					const tr = document.createElement('tr');
					const pct = Math.max(4, Math.min(100, Math.round((r.durationMs / maxDur) * 100)));
					const tdMethod = document.createElement('td');
					tdMethod.textContent = r.method;
					const tdUrl = document.createElement('td');
					tdUrl.title = r.url;
					tdUrl.textContent = r.url.slice(0, 52);
					const tdStatus = document.createElement('td');
					tdStatus.textContent = String(r.status || 'ERR');
					const tdVia = document.createElement('td');
					tdVia.textContent = r.via;
					const tdType = document.createElement('td');
					tdType.textContent = r.type.slice(0, 20);
					const tdTime = document.createElement('td');
					tdTime.textContent = `${r.durationMs} ms`;
					const tdWaterfall = document.createElement('td');
					const bar = document.createElement('span');
					bar.className = 'vibe-edge-dt-waterfall';
					bar.style.width = `${pct}px`;
					tdWaterfall.append(bar);
					tr.append(tdMethod, tdUrl, tdStatus, tdVia, tdType, tdTime, tdWaterfall);
					tbody.append(tr);
				}
				table.append(tbody);
				scroll.append(table);
				container.append(scroll);
			}

			function renderDevToolsSources(container: HTMLElement): void {
				const scroll = document.createElement('div');
				scroll.className = 'vibe-edge-dt-scroll';
				const src = activeTab?.lastSourceHtml || `// Source for ${activeTab?.url ?? START_URL}\n// Click a line number to toggle a breakpoint.`;
				const lines = src.split('\n').slice(0, 200);
				for (let i = 0; i < lines.length; i++) {
					const lineNo = i + 1;
					const row = document.createElement('div');
					row.style.display = 'flex';
					row.style.gap = '10px';
					row.style.cursor = 'pointer';
					if (breakpoints.has(lineNo)) {
						row.style.background = 'rgba(209, 52, 56, 0.2)';
					}
					const gutter = document.createElement('span');
					gutter.style.minWidth = '32px';
					gutter.style.opacity = '0.6';
					gutter.style.textAlign = 'right';
					gutter.textContent = (breakpoints.has(lineNo) ? '● ' : '') + String(lineNo);
					const code = document.createElement('span');
					code.style.whiteSpace = 'pre';
					code.textContent = lines[i];
					row.append(gutter, code);
					row.addEventListener('click', () => {
						if (breakpoints.has(lineNo)) breakpoints.delete(lineNo);
						else breakpoints.add(lineNo);
						renderDevTools();
					});
					scroll.append(row);
				}
				container.append(scroll);
			}

			function renderDevToolsPerformance(container: HTMLElement): void {
				const scroll = document.createElement('div');
				scroll.className = 'vibe-edge-dt-scroll';
				const bar = document.createElement('div');
				bar.style.display = 'flex';
				bar.style.gap = '8px';
				bar.style.marginBottom = '10px';
				const recBtn = makeButton('vibe-edge-action-btn', perfRecording ? 'Stop snapshot' : 'Record snapshot', 'Record performance snapshot', () => {
					perfRecording = !perfRecording;
					const mem = (performance as Performance & { memory?: { usedJSHeapSize?: number } }).memory?.usedJSHeapSize ?? 0;
					perfSamples.push({
						time: Date.now(),
						heapMb: Math.round((mem / 1048576) * 10) / 10,
						tabs: tabs.length,
						requests: networkRecords.length,
					});
					renderDevTools();
				});
				bar.append(recBtn);
				scroll.append(bar);

				const stats = document.createElement('div');
				const avgNet = networkRecords.length
					? Math.round(networkRecords.reduce((a, b) => a + b.durationMs, 0) / networkRecords.length)
					: 0;
				stats.innerHTML = `
					<div>Open tabs: <strong>${tabs.length}</strong></div>
					<div>Stomp requests captured: <strong>${networkRecords.length}</strong> (avg ${avgNet} ms)</div>
					<div>State backend: <strong>${engine.statusLabel()}</strong></div>
					<div>Snapshots recorded: <strong>${perfSamples.length}</strong></div>
				`;
				scroll.append(stats);
				container.append(scroll);
			}

			// ---- Keyboard Shortcuts & Dismiss Handlers ----

			const onKeyDown = (e: KeyboardEvent): void => {
				if (e.key === 'F12') {
					e.preventDefault();
					if (!engine.isWasmActive()) return;
					toggleDevTools();
				} else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 't') {
					e.preventDefault();
					if (!engine.isWasmActive()) return;
					createTab(START_URL, true);
				} else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'w') {
					e.preventDefault();
					if (!engine.isWasmActive()) return;
					if (activeTab) closeTab(activeTab);
				} else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'l') {
					e.preventDefault();
					addressInput.focus();
					addressInput.select();
				} else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
					e.preventDefault();
					if (!engine.isWasmActive()) return;
					findBarOpen = !findBarOpen;
					findBar.hidden = !findBarOpen;
					if (findBarOpen) {
						engine.dispatch('open_find');
						findInput.focus();
						findInput.select();
					} else {
						clearFindHighlights();
						engine.dispatch('close_find');
					}
				} else if (e.key === 'F3' && findBarOpen && findInput.value.trim()) {
					e.preventDefault();
					if (!engine.isWasmActive()) return;
					runFindOnPage(findInput.value, e.shiftKey, true);
				} else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'r') {
					e.preventDefault();
					if (!engine.isWasmActive()) return;
					reloadOrStop();
				} else if (e.key === 'Escape') {
					closeTransientPopups();
				}
			};
			root.tabIndex = -1;
			root.addEventListener('keydown', onKeyDown);
			const onWindowF12 = (e: KeyboardEvent): void => {
				if (e.key !== 'F12' || e.defaultPrevented || !engine.isWasmActive()) return;
				if (!root.isConnected || (!root.closest('.vo-window.is-focused') && !root.closest('.vibebox-invm-window[data-active="true"]'))) return;
				e.preventDefault();
				toggleDevTools();
			};
			window.addEventListener('keydown', onWindowF12);

			const onRootClick = (): void => {
				if (moreMenuOpen) {
					moreMenuOpen = false;
					moreMenuEl.hidden = true;
				}
				if (favPopoverOpen) {
					favPopoverOpen = false;
					favPopoverEl.hidden = true;
				}
			};
			root.addEventListener('click', onRootClick);

			// ---- Initialize WASM Bridge & First Tab ----

			function renderWasmLoadError(message: string): void {
				const panel = document.createElement('div');
				panel.className = 'vibe-edge-start';
				const inner = document.createElement('div');
				inner.className = 'vibe-edge-start-inner';
				const header = document.createElement('div');
				header.className = 'vibe-edge-start-header';
				const logo = document.createElement('div');
				logo.className = 'vibe-edge-start-logo';
				logo.innerHTML = ICON_SVG.edgeLogo;
				const titleWrap = document.createElement('div');
				const h1 = document.createElement('h1');
				h1.className = 'vibe-edge-start-title';
				h1.textContent = 'Microsoft Edge failed to load vibe-edge.wasm';
				const sub = document.createElement('div');
				sub.className = 'vibe-edge-start-sub';
				sub.textContent = message;
				titleWrap.append(h1, sub);
				header.append(logo, titleWrap);

				const retryBtn = makeButton('vibe-edge-action-btn', 'Retry loading vibe-edge.wasm', 'Retry', () => {
					bootEngine();
				});
				retryBtn.style.marginTop = '16px';
				inner.append(header, retryBtn);
				panel.append(inner);
				viewport.replaceChildren(panel);
			}

			function bootEngine(): void {
				const loading = document.createElement('div');
				loading.className = 'vibe-edge-start';
				const inner = document.createElement('div');
				inner.className = 'vibe-edge-start-inner';
				inner.textContent = 'Loading vibe-edge.wasm...';
				loading.append(inner);
				viewport.replaceChildren(loading);

				void engine
					.initWasm()
					.then(() => {
						if (closed) return;
						applyTheme();
						viewport.replaceChildren();
						if (tabs.length === 0) {
							createTab(options.initialUrl || START_URL, true);
						} else if (activeTab?.url === START_URL) {
							renderStartPage(activeTab);
						}
						if (settingsOpen && settingsSection === 'about') {
							renderSettings();
						}
					})
					.catch((err) => {
						if (closed) return;
						const msg = err instanceof Error ? err.message : String(err);
						renderWasmLoadError(msg);
					});
			}

			bootEngine();

			return () => {
				closed = true;
				resizeObserver?.disconnect();
				stopTitlebarDrag();
				root.removeEventListener('keydown', onKeyDown);
				window.removeEventListener('keydown', onWindowF12);
				root.removeEventListener('click', onRootClick);
				for (const t of tabs) {
					detachStompFrame(t);
				}
			};
		},
	});
}
