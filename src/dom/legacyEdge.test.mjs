import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

registerHooks({
	resolve(specifier, context, next) {
		if (/\.css$/.test(specifier)) {
			return {
				shortCircuit: true,
				url: 'stub:empty-css',
			};
		}
		if (specifier === './browser' && context.parentURL?.endsWith('/legacyEdge.ts')) {
			return {
				shortCircuit: true,
				url: 'stub:browser',
			};
		}
		if (/^\.\.?\//.test(specifier) && !/\.[a-z]+$/.test(specifier) && context.parentURL?.endsWith('.ts')) {
			const baseUrl = new URL(specifier, context.parentURL);
			const basePath = fileURLToPath(baseUrl);
			if (existsSync(basePath + '.ts')) {
				return next(specifier + '.ts', context);
			}
			if (existsSync(basePath + '/index.ts')) {
				return next(specifier + '/index.ts', context);
			}
		}
		return next(specifier, context);
	},
	load(url, context, next) {
		if (url === 'stub:empty-css') {
			return {
				shortCircuit: true,
				format: 'module',
				source: 'export default {};',
			};
		}
		if (url === 'stub:browser') {
			return {
				shortCircuit: true,
				format: 'module',
				source: 'export const getStompController = async () => null; export const stompFetch = async () => new Response("");',
			};
		}
		return next(url, context);
	},
});

const { VibeEdgeEngineBridge, evalDevToolsJs } = await import('./legacyEdge.ts');

function createMockEdgeWasm() {
	const memory = new WebAssembly.Memory({ initial: 2 });
	const allocs = new Map();
	const freed = [];
	let nextPtr = 64;
	const dispatched = [];
	const tabGuids = ['11111111-1111-4111-8111-111111111111'];
	let nextGuidSeq = 2;
	let theme = 'Light';
	let devtoolsOpen = false;
	let devtoolsPanel = 'Elements';
	let currentTabId = tabGuids[0];

	const alloc = (len) => {
		const ptr = nextPtr;
		nextPtr += ((len + 7) & ~7) || 8;
		allocs.set(ptr, len);
		return ptr;
	};

	const free = (ptr, len) => {
		assert.equal(allocs.get(ptr), len, `Expected edge_free(${ptr}, ${len}) to match allocation ${allocs.get(ptr)}`);
		allocs.delete(ptr);
		freed.push([ptr, len]);
	};

	const writeLengthPrefixed = (obj) => {
		const json = JSON.stringify(obj);
		const bytes = new TextEncoder().encode(json);
		const ptr = alloc(4 + bytes.length);
		const view = new DataView(memory.buffer);
		view.setUint32(ptr, bytes.length, true);
		new Uint8Array(memory.buffer, ptr + 4, bytes.length).set(bytes);
		return ptr;
	};

	const makeSnapshot = () => ({
		theme,
		is_private: false,
		current_tab_id: currentTabId,
		tabs: tabGuids.map((id) => ({ id, address: 'about:start', title: 'New tab' })),
		settings: {
			search_provider: 'Bing',
			show_favorites_bar: false,
			show_home_button: true,
			send_do_not_track: false,
			block_popups: true,
			offer_to_save_passwords: true,
			save_form_entries: true,
		},
		devtools_open: devtoolsOpen,
		devtools_panel: devtoolsPanel,
	});

	const exports = {
		memory,
		edge_init: () => 1,
		edge_alloc: alloc,
		edge_free: free,
		edge_snapshot: () => writeLengthPrefixed(makeSnapshot()),
		edge_dispatch: (ptr, len) => {
			const raw = new TextDecoder().decode(new Uint8Array(memory.buffer, ptr, len));
			const cmd = JSON.parse(raw);
			dispatched.push(cmd);
			let data = null;
			if (cmd.cmd === 'new_tab') {
				const newGuid = `00000000-0000-4000-8000-${String(nextGuidSeq++).padStart(12, '0')}`;
				tabGuids.push(newGuid);
				currentTabId = newGuid;
				data = { tab_id: newGuid };
			} else if (cmd.cmd === 'switch_tab') {
				currentTabId = cmd.tab_id;
			} else if (cmd.cmd === 'close_tab') {
				const idx = tabGuids.indexOf(cmd.tab_id);
				if (idx !== -1) tabGuids.splice(idx, 1);
			} else if (cmd.cmd === 'set_theme') {
				theme = cmd.theme;
			} else if (cmd.cmd === 'devtools_toggle') {
				devtoolsOpen = !devtoolsOpen;
				data = { devtools_open: devtoolsOpen };
			} else if (cmd.cmd === 'devtools_select_panel') {
				devtoolsPanel = cmd.panel;
			}
			return writeLengthPrefixed({
				ok: true,
				error: null,
				effects: [],
				data,
				snapshot: makeSnapshot(),
			});
		},
	};

	return { exports, allocs, freed, dispatched };
}

test('VibeEdgeEngineBridge sends serde-tagged EdgeCommand payloads, tracks GUIDs, and frees all WASM buffers', async () => {
	const mock = createMockEdgeWasm();
	const bridge = new VibeEdgeEngineBridge(false);

	// Tab created before initWasm resolves is synced against initial Rust snapshot
	bridge.dispatch('new_tab', { id: 1, url: 'https://example.com/' });
	await bridge.initWasm(mock.exports);

	assert.equal(bridge.isWasmActive(), true);
	assert.equal(mock.allocs.size, 0, 'all WASM allocations freed after initWasm');

	// Create second tab, switch back to tab 1, navigate, toggle devtools, close tab 2
	bridge.dispatch('new_tab', { id: 2, url: 'https://bing.com/' });
	bridge.dispatch('select_tab', { id: 1 });
	bridge.dispatch('navigate', { id: 1, url: 'https://example.org/' });
	bridge.dispatch('devtools_toggle', {});
	bridge.dispatch('devtools_select_panel', { panel: 'console' });
	bridge.dispatch('devtools_eval', { expression: '1 + 2' });
	bridge.dispatch('set_theme', { theme: 'Dark' });
	bridge.dispatch('close_tab', { id: 2 });

	const snap = bridge.snapshot();
	assert.equal(snap.theme, 'Dark');
	assert.equal(snap.devtoolsOpen, true);
	assert.equal(snap.devtoolsPanel, 'console');
	assert.equal(mock.allocs.size, 0, 'zero leaked WASM allocations after dispatch and snapshot calls');
	assert.ok(mock.freed.length >= 10, 'edge_free called for every input and output buffer');

	assert.deepEqual(mock.dispatched[0], {
		cmd: 'navigate',
		input: 'https://example.com/',
		tab_id: '11111111-1111-4111-8111-111111111111',
	});
	assert.equal(mock.dispatched[1].cmd, 'new_tab');
	assert.equal(mock.dispatched[1].url, 'https://bing.com/');
	assert.deepEqual(mock.dispatched[2], {
		cmd: 'switch_tab',
		tab_id: '11111111-1111-4111-8111-111111111111',
	});
	assert.deepEqual(mock.dispatched[3], {
		cmd: 'navigate',
		input: 'https://example.org/',
		tab_id: '11111111-1111-4111-8111-111111111111',
	});
	assert.deepEqual(mock.dispatched[4], { cmd: 'devtools_toggle' });
	assert.deepEqual(mock.dispatched[5], { cmd: 'devtools_select_panel', panel: 'Console' });
	assert.deepEqual(mock.dispatched[6], { cmd: 'devtools_eval', expression: '1 + 2' });
	assert.deepEqual(mock.dispatched[7], { cmd: 'set_theme', theme: 'Dark' });
	assert.deepEqual(mock.dispatched[8], {
		cmd: 'close_tab',
		tab_id: '00000000-0000-4000-8000-000000000002',
	});
});

test('evalDevToolsJs handles expressions, multi-statement blocks, and cross-origin SecurityError fallback', () => {
	assert.equal(
		evalDevToolsJs('1 + 2 * 3', { location: 'https://example.com', title: 'Ex', tabs: 2 }),
		7
	);
	assert.equal(
		evalDevToolsJs('const a = 4; const b = 5; return `${location}:${a * b}:${tabs}`;', {
			location: 'https://example.com',
			title: 'Ex',
			tabs: 3,
		}),
		'https://example.com:20:3'
	);
	assert.equal(
		evalDevToolsJs('tabs + 10', {
			location: 'about:start',
			title: 'Start',
			tabs: 1,
			contentWindow: {
				eval() {
					throw new DOMException('Blocked a frame with origin', 'SecurityError');
				},
			},
		}),
		11
	);
});

test('VibeEdgeEngineBridge rejects load failures and never silently falls back to TS state', async () => {
	const bridge = new VibeEdgeEngineBridge(false);
	await assert.rejects(() => bridge.initWasm({}), /missing required exports/i);
	assert.equal(bridge.isWasmActive(), false);
	assert.match(bridge.getLoadError() ?? '', /missing required exports/i);
	assert.throws(() => bridge.snapshot(), /vibe-edge\.wasm unavailable/i);
	assert.throws(() => bridge.dispatch('new_tab', { id: 1, url: 'https://example.com/' }), /vibe-edge\.wasm unavailable/i);

	const badSnapBridge = new VibeEdgeEngineBridge(false);
	const mock = createMockEdgeWasm();
	const originalSnapshot = mock.exports.edge_snapshot;
	mock.exports.edge_snapshot = () => 0;
	await assert.rejects(() => badSnapBridge.initWasm(mock.exports), /invalid JSON/i);
	assert.equal(badSnapBridge.isWasmActive(), false);

	const runtimeFailBridge = new VibeEdgeEngineBridge(false);
	mock.exports.edge_snapshot = originalSnapshot;
	await runtimeFailBridge.initWasm(mock.exports);
	mock.exports.edge_snapshot = () => 0;
	assert.throws(() => runtimeFailBridge.snapshot(), /invalid JSON/i);
	assert.equal(runtimeFailBridge.getLoadError(), 'vibe-edge.wasm edge_snapshot() returned invalid JSON');
});
