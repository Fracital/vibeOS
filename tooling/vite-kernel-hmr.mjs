import path from 'node:path';

export const VIBE_WASM_HOT_RELOAD_EVENT = 'vibeos:wasm-hot-reload';
export const VIBE_KERNEL_HMR_EVENT = 'vibeos:kernel-hmr';

const VIBE_HOT_WASM_RE = /(?:^|\/)public\/vibedos-wasm\/vibe-hot\.wasm$/;
const VIBE_CORE_WASM_RE = /(?:^|\/)public\/vibedos-wasm\/(vibe-core(?:-mt)?)\.wasm$/;
const DOS_TS_RE = /(?:^|\/)src\/dos\/.+\.ts$/;
const NT_X86HLE_CSS_RE = /(?:^|\/)src\/nt\/x86hle\/.+\.css$/;
const NT_TS_RE = /(?:^|\/)src\/nt\/.+\.ts$/;

function toPosixPath(filePath, root) {
	const normalized = String(filePath).replace(/\\/g, '/');
	if (!root) return normalized.replace(/^\.\//, '');
	const normRoot = String(root).replace(/\\/g, '/').replace(/\/+$/, '');
	if (normalized.startsWith(`${normRoot}/`)) {
		return normalized.slice(normRoot.length + 1);
	}
	return normalized.replace(/^\.\//, '');
}

export function classifyKernelHmrFile(filePath, root = '') {
	const relFile = toPosixPath(filePath, root);

	if (VIBE_HOT_WASM_RE.test(relFile)) {
		return {
			action: 'wasm-hot',
			module: 'vibe-hot',
			urlBase: '/vibedos-wasm/vibe-hot.wasm',
			file: relFile,
		};
	}

	const coreMatch = VIBE_CORE_WASM_RE.exec(relFile);
	if (coreMatch) {
		return {
			action: 'kernel-hmr',
			kind: 'core-wasm',
			module: coreMatch[1],
			file: relFile,
		};
	}

	if (DOS_TS_RE.test(relFile)) {
		return {
			action: 'kernel-hmr',
			kind: 'dos-ts',
			file: relFile,
		};
	}

	if (NT_X86HLE_CSS_RE.test(relFile)) {
		return {
			action: 'css-passthrough',
			file: relFile,
		};
	}

	if (NT_TS_RE.test(relFile)) {
		return {
			action: 'kernel-hmr',
			kind: 'nt-ts',
			file: relFile,
		};
	}

	return null;
}

function sendCustomHmr(server, payload) {
	if (server?.ws && typeof server.ws.send === 'function') {
		server.ws.send(payload);
		return true;
	}
	if (server?.hot && typeof server.hot.send === 'function') {
		server.hot.send(payload);
		return true;
	}
	if (server?.environments?.client?.hot && typeof server.environments.client.hot.send === 'function') {
		server.environments.client.hot.send(payload);
		return true;
	}
	return false;
}

export function vibeKernelHmrPlugin(options = {}) {
	let projectRoot = options.root ? path.resolve(options.root) : '';
	const now = typeof options.now === 'function' ? options.now : () => Date.now();
	const dedupeWindowMs = typeof options.dedupeWindowMs === 'number' ? options.dedupeWindowMs : 25;
	// Track watcher-originated WASM sends so handleHotUpdate does not emit a duplicate event.
	const lastWatcherSendByFile = new Map();

	function dispatchClassification(classification, server, timestamp) {
		if (classification.action === 'wasm-hot') {
			sendCustomHmr(server, {
				type: 'custom',
				event: VIBE_WASM_HOT_RELOAD_EVENT,
				data: {
					module: classification.module,
					url: `${classification.urlBase}?t=${timestamp}`,
					timestamp,
				},
			});
			return true;
		}

		if (classification.action === 'kernel-hmr') {
			sendCustomHmr(server, {
				type: 'custom',
				event: VIBE_KERNEL_HMR_EVENT,
				data: {
					kind: classification.kind,
					file: classification.file,
					timestamp,
				},
			});
			return true;
		}

		return false;
	}

	return {
		name: 'vibeos-kernel-hmr',

		configResolved(config) {
			if (!projectRoot && config?.root) {
				projectRoot = path.resolve(config.root);
			}
		},

		configureServer(server) {
			const root = projectRoot || (server?.config?.root ? path.resolve(server.config.root) : process.cwd());
			projectRoot = root;

			const watchTargets = [
				path.resolve(root, 'public/vibedos-wasm'),
				path.resolve(root, 'src/dos'),
				path.resolve(root, 'src/nt'),
			];

			if (server?.watcher && typeof server.watcher.add === 'function') {
				server.watcher.add(watchTargets);
			}

			// Public WASM binaries sit outside Vite's JS module graph, so watch them
			// directly on the FS watcher to guarantee custom HMR delivery on rebuilds.
			const onWasmFsEvent = (changedFile) => {
				const classification = classifyKernelHmrFile(changedFile, root);
				if (!classification) return;
				if (classification.action !== 'wasm-hot' && classification.kind !== 'core-wasm') return;
				const ts = now();
				lastWatcherSendByFile.set(classification.file, ts);
				dispatchClassification(classification, server, ts);
			};

			if (server?.watcher && typeof server.watcher.on === 'function') {
				server.watcher.on('change', onWasmFsEvent);
				server.watcher.on('add', onWasmFsEvent);
			}
		},

		handleHotUpdate(ctx) {
			const root = projectRoot || (ctx?.server?.config?.root ? path.resolve(ctx.server.config.root) : '');
			const classification = classifyKernelHmrFile(ctx?.file ?? '', root);
			if (!classification) return undefined;

			// Let Vite's built-in CSS HMR apply stylesheet edits with zero reload.
			if (classification.action === 'css-passthrough') {
				return undefined;
			}

			const ts = typeof ctx?.timestamp === 'number' ? ctx.timestamp : now();
			const lastWatcherTs = lastWatcherSendByFile.get(classification.file);
			if (lastWatcherTs != null && Math.abs(ts - lastWatcherTs) <= dedupeWindowMs) {
				lastWatcherSendByFile.delete(classification.file);
				return [];
			}

			dispatchClassification(classification, ctx.server, ts);
			// Return an empty module list to prevent Vite from triggering a full-page reload.
			return [];
		},
	};
}
